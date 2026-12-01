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

test("подпись = HMAC_SHA256(secret, nonce + kid), lowercase hex, без разделителя", () => {
  const nonce = "1761552000123", kid = "a1b2c3d4e5f6a7b8", secret = "MYSECRET";
  const expected = createHmac("sha256", secret).update(nonce + kid).digest("hex");
  assert.equal(signRequest(nonce, kid, secret), expected);
  assert.match(signRequest(nonce, kid, secret), /^[0-9a-f]{64}$/);
});

test("buildQuery пропускает пустые и кодирует", () => {
  assert.equal(buildQuery({ market: "btcusdt", page: 1, x: undefined, y: "" }), "market=btcusdt&page=1");
  assert.equal(buildQuery({}), "");
});

test("белый список: торговый/неизвестный путь отклоняется ДО сети", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return reply(200, []); };
  await assert.rejects(() => safetradeGet("/trade/market/orders", {}, CREDS, { fetchImpl }), (e) => e.exit === EXIT.usage);
  await assert.rejects(() => safetradeGet("/trade/account/withdraws/generate_code", {}, CREDS, { fetchImpl }), (e) => e.exit === EXIT.usage);
  assert.equal(called, false, "в сеть ничего не ушло");
});

test("заголовки X-Auth-*, подпись точно по nonce+kid", async () => {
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

test("ретрай получает СВЕЖИЙ nonce (replay protection)", async () => {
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
  assert.notEqual(nonces[0], nonces[1], "nonce обязан быть новым на каждой попытке");
});

test("401 authz.* → код 3 с текстом сервера", async () => {
  const fetchImpl = async () => reply(401, { errors: ["authz.invalid_signature"] });
  await assert.rejects(
    () => safetradeGet("/trade/account/members/me", {}, CREDS, { fetchImpl }),
    (e) => e.exit === EXIT.auth && /authz.invalid_signature/.test(e.message),
  );
});

test("422 → код 2; 429 после попыток → код 4", async () => {
  await assert.rejects(
    () => safetradeGet("/trade/market/trades", {}, CREDS, { fetchImpl: async () => reply(422, { errors: ["market.invalid"] }) }),
    (e) => e.exit === EXIT.data,
  );
  await assert.rejects(
    () => safetradeGet("/trade/market/trades", {}, CREDS, { fetchImpl: async () => reply(429, {}), sleep: async () => {} }),
    (e) => e.exit === EXIT.rate,
  );
});

test("fetchAllPages: страницы до короткого батча", async () => {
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

test("fetchAllPages: maxPages ограничивает и помечает truncated", async () => {
  const fetchImpl = async () => reply(200, [{ id: 1 }, { id: 2 }]);
  const res = await fetchAllPages("/trade/market/trades", {}, CREDS, { fetchImpl, limit: 2, maxPages: 2, now: () => 1700000000000 });
  assert.equal(res.pages, 2);
  assert.equal(res.truncated, true);
});

test("timeRange: даты → Unix-секунды, конец дня включительно", () => {
  const r = timeRange("2026-11-01", "2026-11-01");
  assert.equal(r.time_from, Date.parse("2026-11-01T00:00:00Z") / 1000);
  assert.equal(r.time_to, Date.parse("2026-11-01T23:59:59Z") / 1000);
  assert.deepEqual(timeRange(undefined, undefined), {});
  assert.throws(() => timeRange("2026-11-01", undefined), (e) => e.exit === EXIT.usage);
  assert.throws(() => timeRange("2026-11-02", "2026-11-01"), (e) => e.exit === EXIT.usage);
});

test("assertSide / assertWithdrawType валидируют", () => {
  assert.equal(assertSide("buy"), "buy");
  assert.throws(() => assertSide("long"), (e) => e.exit === EXIT.usage);
  assert.equal(assertWithdrawType("onchain"), "onchain");
  assert.throws(() => assertWithdrawType("2"), (e) => e.exit === EXIT.usage);
});

test("saveSafetradeCreds → секция safetrade в keys.json (600)", () => {
  const path = saveSafetradeCreds({ apiKey: "STK", apiSecret: "STS" });
  assert.equal(path, keysFilePath());
  assert.equal((statSync(path).mode & 0o777).toString(8), "600");
  const info = resolveSafetradeCreds();
  assert.equal(info.source, "file");
  assert.deepEqual(info.creds, { apiKey: "STK", apiSecret: "STS" });
});

test("все сервисы в одном keys.json: nalog + bybit + safetrade", () => {
  saveKey("cb_live_UNIT");
  saveBybitCreds({ apiKey: "BK", apiSecret: "BS" });
  saveSafetradeCreds({ apiKey: "STK2", apiSecret: "STS2" });
  const data = JSON.parse(readFileSync(keysFilePath(), "utf8"));
  assert.equal(data.nalog.apiKey, "cb_live_UNIT");
  assert.equal(data.bybit.apiKey, "BK");
  assert.equal(data.safetrade.apiKey, "STK2");
});

test("resolveSafetradeCreds: env приоритетнее файла (дочерний процесс)", () => {
  // Под node --test присваивания process.env внутри колбэка не видны импортированным
  // модулям (раннер клонирует env для теста), если ключ уже был в окружении процесса.
  // Приоритет проверяем в дочернем процессе с явным env — там поведение штатное.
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

// --- CLI (spawn, без сети) ---
const CLI = fileURLToPath(new URL("../../dist/src/cli.js", import.meta.url));
const cliDir = mkdtempSync(join(tmpdir(), "nalog-safetrade-cli-"));
function run(args, { input = "", env = {} } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    input, encoding: "utf8",
    env: { ...process.env, NALOG_CONFIG_DIR: cliDir, SAFETRADE_API_KEY: "", SAFETRADE_API_SECRET: "", ...env },
  });
}

test("safetrade key set через stdin кладёт файл 600, секрет не печатает", () => {
  const r = run(["safetrade", "key", "set"], { input: '{"apiKey":"***","apiSecret":"AS"}' });
  assert.equal(r.status, 0);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.equal(body.mode, "600");
  assert.ok(!r.stdout.includes("AS"), "секрет не должен попадать в stdout");
});

test("safetrade без ключа → код 3", () => {
  const empty = mkdtempSync(join(tmpdir(), "nalog-st-empty-"));
  const r = run(["safetrade", "trades"], { env: { NALOG_CONFIG_DIR: empty } });
  assert.equal(r.status, 3);
});

test("safetrade trades --from без --to → код 6 ДО сети", () => {
  const r = run(["safetrade", "trades", "--from", "2026-11-01"], { env: { SAFETRADE_API_KEY: "***", SAFETRADE_API_SECRET: "***" } });
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /--from и --to/);
});

test("safetrade неизвестная подкоманда → код 6", () => {
  const r = run(["safetrade", "order"], { env: { SAFETRADE_API_KEY: "***", SAFETRADE_API_SECRET: "***" } });
  assert.equal(r.status, 6);
});
