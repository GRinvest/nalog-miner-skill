import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  signRequest, buildQuery, safetradeGet, fetchAllPages, timeRange,
  assertSide, assertWithdrawType, resetNonce,
} from "../../dist/integrations/safetrade/safetrade.js";
import {
  resolveSafetradeCreds, saveSafetradeCreds, keysFilePath, saveKey, saveBybitCreds,
} from "../../dist/src/config.js";
import { EXIT } from "../../dist/src/errors.js";

const dir = mkdtempSync(join(tmpdir(), "nalog-safetrade-"));
process.env.NALOG_CONFIG_DIR = dir;
delete process.env.SAFETRADE_API_KEY;
delete process.env.SAFETRADE_API_SECRET;

const CREDS = { apiKey: "TESTKID", apiSecret: "TESTSECRET" };

function reply(status, body, headers = {}) {
  return {
    ok: status < 400,
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  };
}

test("signature is HMAC_SHA256(secret, nonce + kid), lowercase hex, no separator", () => {
  const nonce = "1761552000123", kid = "a1b2c3d4e5f6a7b8", secret = "MYSECRET";
  const expected = createHmac("sha256", secret).update(nonce + kid).digest("hex");
  assert.equal(signRequest(nonce, kid, secret), expected);
  assert.match(signRequest(nonce, kid, secret), /^[0-9a-f]{64}$/);
});

test("buildQuery skips empty values and encodes", () => {
  assert.equal(buildQuery({ market: "btcusdt", page: 1, x: undefined, y: "" }), "market=btcusdt&page=1");
  assert.equal(buildQuery({}), "");
});

test("allowlist: a trade or unknown path is refused before the network", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return reply(200, []); };
  await assert.rejects(() => safetradeGet("/trade/market/orders", {}, CREDS, { fetchImpl }), (e) => e.exit === EXIT.usage);
  await assert.rejects(() => safetradeGet("/trade/account/withdraws/generate_code", {}, CREDS, { fetchImpl }), (e) => e.exit === EXIT.usage);
  assert.equal(called, false, "nothing was sent");
});

test("X-Auth headers, signature matches nonce+kid", async () => {
  resetNonce();
  let init;
  const fetchImpl = async (_u, i) => { init = i; return reply(200, []); };
  await safetradeGet("/trade/account/members/me", {}, CREDS, { fetchImpl, now: () => 1700000000000 });
  assert.equal(init.method, "GET");
  assert.equal(init.headers["X-Auth-Apikey"], "TESTKID");
  const nonce = init.headers["X-Auth-Nonce"];
  const expected = createHmac("sha256", CREDS.apiSecret).update(nonce + "TESTKID").digest("hex");
  assert.equal(init.headers["X-Auth-Signature"], expected);
});

test("a retry gets a FRESH nonce (replay protection)", async () => {
  resetNonce();
  const nonces = [];
  let attempt = 0;
  const fetchImpl = async (_u, i) => {
    nonces.push(i.headers["X-Auth-Nonce"]);
    attempt++;
    if (attempt === 1) throw new Error("network down");
    return reply(200, []);
  };
  await safetradeGet("/trade/market/trades", { market: "btcusdt" }, CREDS, {
    fetchImpl, sleep: async () => {}, now: () => 1700000000000,
  });
  assert.equal(nonces.length, 2);
  assert.notEqual(nonces[0], nonces[1], "nonce must be fresh on every attempt");
});

test("401 authz.* is exit 3 with the server text", async () => {
  const fetchImpl = async () => reply(401, { errors: ["authz.invalid_signature"] });
  await assert.rejects(
    () => safetradeGet("/trade/account/members/me", {}, CREDS, { fetchImpl }),
    (e) => e.exit === EXIT.auth && /authz.invalid_signature/.test(e.message),
  );
});

test("422 is exit 2; 429 after retries is exit 4", async () => {
  await assert.rejects(
    () => safetradeGet("/trade/market/trades", {}, CREDS, { fetchImpl: async () => reply(422, { errors: ["market.invalid"] }) }),
    (e) => e.exit === EXIT.data,
  );
  await assert.rejects(
    () => safetradeGet("/trade/market/trades", {}, CREDS, { fetchImpl: async () => reply(429, {}), sleep: async () => {} }),
    (e) => e.exit === EXIT.rate,
  );
});

test("fetchAllPages: pages stop at a short batch", async () => {
  const fetchImpl = async (url) => {
    const page = Number(new URL(url).searchParams.get("page"));
    if (page === 1) return reply(200, [{ id: 1 }, { id: 2 }]);
    return reply(200, [{ id: 3 }]);
  };
  const res = await fetchAllPages("/trade/account/deposits", {}, CREDS, { fetchImpl, limit: 2, now: () => 1700000000000 });
  assert.equal(res.rows.length, 3);
  assert.equal(res.pages, 2);
  assert.equal(res.truncated, false);
});

test("fetchAllPages: maxPages caps pages and sets truncated", async () => {
  const fetchImpl = async () => reply(200, [{ id: 1 }, { id: 2 }]);
  const res = await fetchAllPages("/trade/market/trades", {}, CREDS, { fetchImpl, limit: 2, maxPages: 2, now: () => 1700000000000 });
  assert.equal(res.pages, 2);
  assert.equal(res.truncated, true);
});

test("timeRange: dates become Unix seconds, end of day inclusive", () => {
  const r = timeRange("2026-11-01", "2026-11-01");
  assert.equal(r.time_from, Date.parse("2026-11-01T00:00:00Z") / 1000);
  assert.equal(r.time_to, Date.parse("2026-11-01T23:59:59Z") / 1000);
  assert.deepEqual(timeRange(undefined, undefined), {});
  assert.throws(() => timeRange("2026-11-01", undefined), (e) => e.exit === EXIT.usage);
  assert.throws(() => timeRange("2026-11-02", "2026-11-01"), (e) => e.exit === EXIT.usage);
});

test("assertSide and assertWithdrawType validate", () => {
  assert.equal(assertSide("buy"), "buy");
  assert.throws(() => assertSide("long"), (e) => e.exit === EXIT.usage);
  assert.equal(assertWithdrawType("onchain"), "onchain");
  assert.throws(() => assertWithdrawType("2"), (e) => e.exit === EXIT.usage);
});

test("saveSafetradeCreds writes the safetrade section in keys.json (600)", () => {
  const path = saveSafetradeCreds({ apiKey: "STK", apiSecret: "STS" });
  assert.equal(path, keysFilePath());
  assert.equal((statSync(path).mode & 0o777).toString(8), "600");
  const info = resolveSafetradeCreds();
  assert.equal(info.source, "file");
  assert.deepEqual(info.creds, { apiKey: "STK", apiSecret: "STS" });
});

test("all services live in one keys.json: nalog + bybit + safetrade", () => {
  saveKey("cb_live_UNIT");
  saveBybitCreds({ apiKey: "BK", apiSecret: "BS" });
  saveSafetradeCreds({ apiKey: "STK2", apiSecret: "STS2" });
  const data = JSON.parse(readFileSync(keysFilePath(), "utf8"));
  assert.equal(data.nalog.apiKey, "cb_live_UNIT");
  assert.equal(data.bybit.apiKey, "BK");
  assert.equal(data.safetrade.apiKey, "STK2");
});

test("resolveSafetradeCreds: env wins over the file (child process)", () => {
  // Under node --test, process.env assignments inside a callback are invisible to imported
  // modules (the runner clones env for the test) when the key was already in the process env.
  // Priority is checked in a child process with an explicit env, where behavior is normal.
  const cfgPath = fileURLToPath(new URL("../../dist/src/config.js", import.meta.url));
  const childDir = mkdtempSync(join(tmpdir(), "nalog-st-env-"));
  const script = `
    import { saveSafetradeCreds, resolveSafetradeCreds } from ${JSON.stringify(cfgPath)};
    saveSafetradeCreds({ apiKey: "FILEK", apiSecret: "FILES" });
    console.log(JSON.stringify(resolveSafetradeCreds()));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    env: { ...process.env, NALOG_CONFIG_DIR: childDir, SAFETRADE_API_KEY: "ENVK", SAFETRADE_API_SECRET: "ENVS" },
  });
  assert.equal(r.status, 0, r.stderr);
  const info = JSON.parse(r.stdout);
  assert.equal(info.source, "env");
  assert.deepEqual(info.creds, { apiKey: "ENVK", apiSecret: "ENVS" });
});

// --- CLI (spawn, no network) ---
const CLI = fileURLToPath(new URL("../../dist/src/cli.js", import.meta.url));
const cliDir = mkdtempSync(join(tmpdir(), "nalog-safetrade-cli-"));
function run(args, { input = "", env = {} } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    input, encoding: "utf8",
    env: { ...process.env, NALOG_CONFIG_DIR: cliDir, SAFETRADE_API_KEY: "", SAFETRADE_API_SECRET: "", ...env },
  });
}

test("safetrade key set via stdin writes mode 600 and does not print the secret", () => {
  const r = run(["safetrade", "key", "set"], { input: '{"apiKey":"***","apiSecret":"AS"}' });
  assert.equal(r.status, 0);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.equal(body.mode, "600");
  assert.ok(!r.stdout.includes("AS"), "the secret must not appear in stdout");
});

test("safetrade without a key is exit 3", () => {
  const empty = mkdtempSync(join(tmpdir(), "nalog-st-empty-"));
  const r = run(["safetrade", "trades"], { env: { NALOG_CONFIG_DIR: empty } });
  assert.equal(r.status, 3);
});

test("safetrade trades --from without --to is exit 6 before the network", () => {
  const r = run(["safetrade", "trades", "--from", "2026-11-01"], { env: { SAFETRADE_API_KEY: "***", SAFETRADE_API_SECRET: "***" } });
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /--from and --to/);
});

test("safetrade unknown subcommand is exit 6", () => {
  const r = run(["safetrade", "order"], { env: { SAFETRADE_API_KEY: "***", SAFETRADE_API_SECRET: "***" } });
  assert.equal(r.status, 6);
});
