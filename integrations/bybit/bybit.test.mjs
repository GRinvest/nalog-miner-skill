import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, statSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  signRequest, buildQuery, exitForRetCode, bybitGet, assertReadOnly,
  fetchAllRows, parseDate, chunkWindows, assertCategory, assertWithdrawType,
  TRADE_WINDOW_MS, ASSET_WINDOW_MS,
} from "../../dist/integrations/bybit/bybit.js";
import { resolveBybitCreds, saveBybitCreds, keysFilePath, resolveKey, saveKey } from "../../dist/src/config.js";
import { EXIT } from "../../dist/src/errors.js";

const dir = mkdtempSync(join(tmpdir(), "nalog-bybit-"));
process.env.NALOG_CONFIG_DIR = dir;
delete process.env.BYBIT_API_KEY;
delete process.env.BYBIT_API_SECRET;

const CREDS = { apiKey: "TESTKEY", apiSecret: "TESTSECRET" };

function reply(retCode, result, retMsg = "OK", status = 200) {
  const body = JSON.stringify({ retCode, retMsg, result, retExtInfo: {}, time: 1700000000000 });
  return { ok: status < 400, status, headers: { get: () => null }, text: async () => body };
}

test("подпись GET = HMAC_SHA256(timestamp+key+recvWindow+queryString), lowercase hex", () => {
  const ts = "1658384314791", key = "XXXXXXXXXX", rw = "5000";
  const qs = "category=option&symbol=BTC-29JUL22-25000-C", secret = "MYSECRET";
  const expected = createHmac("sha256", secret).update(ts + key + rw + qs).digest("hex");
  assert.equal(signRequest(ts, key, rw, qs, secret), expected);
  assert.match(signRequest(ts, key, rw, qs, secret), /^[0-9a-f]{64}$/);
});

test("buildQuery пропускает пустые/undefined и кодирует", () => {
  assert.equal(buildQuery({ category: "spot", limit: 100, x: undefined, y: "" }), "category=spot&limit=100");
  assert.equal(buildQuery({}), "");
});

test("белый список: торговый/неизвестный путь отклоняется ДО сети", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return reply(0, {}); };
  await assert.rejects(() => bybitGet("/v5/order/create", {}, CREDS, { fetchImpl }), (e) => e.exit === EXIT.usage);
  await assert.rejects(() => bybitGet("/v5/asset/withdraw/withdraw", {}, CREDS, { fetchImpl }), (e) => e.exit === EXIT.usage);
  assert.equal(called, false, "в сеть ничего не ушло");
});

test("bybitGet шлёт X-BAPI заголовки, подпись точно по queryString", async () => {
  let init, url;
  const fetchImpl = async (u, i) => { url = u; init = i; return reply(0, { list: [] }); };
  await bybitGet("/v5/execution/list", { category: "spot", limit: 100 }, CREDS, { fetchImpl, now: () => 1700000000000 });
  assert.equal(init.method, "GET");
  assert.equal(init.headers["X-BAPI-API-KEY"], "TESTKEY");
  assert.equal(init.headers["X-BAPI-TIMESTAMP"], "1700000000000");
  assert.equal(init.headers["X-BAPI-RECV-WINDOW"], "5000");
  const qs = "category=spot&limit=100";
  assert.ok(url.endsWith(`/v5/execution/list?${qs}`));
  const expected = createHmac("sha256", CREDS.apiSecret).update("1700000000000TESTKEY5000" + qs).digest("hex");
  assert.equal(init.headers["X-BAPI-SIGN"], expected);
});

test("retCode → код выхода", () => {
  assert.equal(exitForRetCode(10003), EXIT.auth);
  assert.equal(exitForRetCode(10004), EXIT.auth);
  assert.equal(exitForRetCode(10006), EXIT.rate);
  assert.equal(exitForRetCode(10018), EXIT.rate);
  assert.equal(exitForRetCode(10001), EXIT.data);
  assert.equal(exitForRetCode(10016), EXIT.internal);
});

test("retCode != 0 → ApiError с текстом retMsg и нужным кодом", async () => {
  const fetchImpl = async () => reply(10003, null, "invalid api_key");
  await assert.rejects(
    () => bybitGet("/v5/user/query-api", {}, CREDS, { fetchImpl }),
    (e) => e.exit === EXIT.auth && /invalid api_key/.test(e.message),
  );
});

test("assertReadOnly: readOnly=0 → отказ (код 3)", () => {
  assert.throws(() => assertReadOnly({ readOnly: 0, permissions: {} }), (e) => e.exit === EXIT.auth);
});

test("assertReadOnly: readOnly=1, но есть права записи → отказ", () => {
  assert.throws(() => assertReadOnly({ readOnly: 1, permissions: { Wallet: ["Withdraw"] } }), (e) => e.exit === EXIT.auth);
  assert.throws(() => assertReadOnly({ readOnly: 1, permissions: { Spot: ["SpotTrade"] } }), (e) => e.exit === EXIT.auth);
});

test("assertReadOnly: чистый read-only (пустые права) → ok", () => {
  assertReadOnly({ readOnly: 1, permissions: { ContractTrade: [], Spot: [], Wallet: [] } });
});

test("fetchAllRows тянет страницы до пустого cursor", async () => {
  let n = 0;
  const fetchImpl = async () => {
    n++;
    if (n === 1) return reply(0, { rows: [{ id: 1 }], nextPageCursor: "C2" });
    return reply(0, { rows: [{ id: 2 }], nextPageCursor: "" });
  };
  const res = await fetchAllRows("/v5/asset/deposit/query-record", { coin: "USDT" }, CREDS, { fetchImpl });
  assert.equal(res.rows.length, 2);
  assert.equal(res.pages, 2);
  assert.equal(res.truncated, false);
});

test("fetchAllRows: maxPages ограничивает и помечает truncated", async () => {
  const fetchImpl = async () => reply(0, { rows: [{ id: 1 }], nextPageCursor: "MORE" });
  const res = await fetchAllRows("/v5/execution/list", { category: "spot" }, CREDS, { fetchImpl, maxPages: 2 });
  assert.equal(res.pages, 2);
  assert.equal(res.truncated, true);
});

test("chunkWindows: сделки 20 дней → 3 окна, каждое ≤7 дней, края совпадают", () => {
  const from = parseDate("2026-11-01"), to = parseDate("2026-11-21");
  const w = chunkWindows(from, to, TRADE_WINDOW_MS);
  assert.equal(w.length, 3);
  for (const x of w) assert.ok(x.endTime - x.startTime <= TRADE_WINDOW_MS);
  assert.equal(w[0].startTime, from);
  assert.equal(w[w.length - 1].endTime, to);
});

test("chunkWindows: вводы 60 дней → окна строго <30 дней", () => {
  const from = parseDate("2026-09-01"), to = parseDate("2026-10-31");
  const w = chunkWindows(from, to, ASSET_WINDOW_MS);
  for (const x of w) assert.ok(x.endTime - x.startTime < 30 * 86400000);
  assert.equal(w[0].startTime, from);
  assert.equal(w[w.length - 1].endTime, to);
});

test("parseDate: невалидная дата → код 6", () => {
  assert.throws(() => parseDate("2026-13-01"), (e) => e.exit === EXIT.usage);
  assert.throws(() => parseDate("01-01-2026"), (e) => e.exit === EXIT.usage);
});

test("assertCategory / assertWithdrawType валидируют", () => {
  assert.equal(assertCategory("spot"), "spot");
  assert.throws(() => assertCategory("futures"), (e) => e.exit === EXIT.usage);
  assert.equal(assertWithdrawType("2"), 2);
  assert.throws(() => assertWithdrawType("5"), (e) => e.exit === EXIT.usage);
});

test("saveBybitCreds кладёт секцию bybit в keys.json (600), resolveBybitCreds читает", () => {
  const path = saveBybitCreds({ apiKey: "K1", apiSecret: "S1" });
  assert.equal(path, keysFilePath());
  assert.equal((statSync(path).mode & 0o777).toString(8), "600");
  const info = resolveBybitCreds();
  assert.equal(info.source, "file");
  assert.deepEqual(info.creds, { apiKey: "K1", apiSecret: "S1" });
});

test("resolveBybitCreds: env приоритетнее файла", () => {
  process.env.BYBIT_API_KEY = "ENVK";
  process.env.BYBIT_API_SECRET = "ENVS";
  const info = resolveBybitCreds();
  assert.equal(info.source, "env");
  assert.deepEqual(info.creds, { apiKey: "ENVK", apiSecret: "ENVS" });
  delete process.env.BYBIT_API_KEY;
  delete process.env.BYBIT_API_SECRET;
});

test("все ключи в одном keys.json: nalog + bybit", () => {
  saveKey("cb_live_UNIT");
  saveBybitCreds({ apiKey: "K2", apiSecret: "S2" });
  const data = JSON.parse(readFileSync(keysFilePath(), "utf8"));
  assert.equal(data.nalog.apiKey, "cb_live_UNIT");
  assert.deepEqual(data.bybit, { apiKey: "K2", apiSecret: "S2" });
  assert.equal(resolveKey().key, "cb_live_UNIT");
});

test("легаси api.key читается и поглощается в keys.json при записи", () => {
  const legacyDir = mkdtempSync(join(tmpdir(), "nalog-legacy-"));
  process.env.NALOG_CONFIG_DIR = legacyDir;
  writeFileSync(join(legacyDir, "api.key"), "cb_live_LEGACY\n", { mode: 0o600 });
  assert.equal(resolveKey().key, "cb_live_LEGACY");
  saveKey("cb_live_LEGACY");
  assert.ok(!existsSync(join(legacyDir, "api.key")), "легаси-файл удалён");
  assert.equal(JSON.parse(readFileSync(join(legacyDir, "keys.json"), "utf8")).nalog.apiKey, "cb_live_LEGACY");
  process.env.NALOG_CONFIG_DIR = dir;
});

// --- CLI (spawn, без сети) ---
const CLI = fileURLToPath(new URL("../../dist/src/cli.js", import.meta.url));
const cliDir = mkdtempSync(join(tmpdir(), "nalog-bybit-cli-"));
function run(args, { input = "", env = {} } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    input, encoding: "utf8",
    env: { ...process.env, NALOG_CONFIG_DIR: cliDir, BYBIT_API_KEY: "", BYBIT_API_SECRET: "", ...env },
  });
}

test("bybit key set через stdin кладёт файл 600, секрет не печатает", () => {
  const r = run(["bybit", "key", "set"], { input: '{"apiKey":"AK","apiSecret":"AS"}' });
  assert.equal(r.status, 0);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.equal(body.mode, "600");
  assert.ok(!r.stdout.includes("AS"), "секрет не должен попадать в stdout");
});

test("bybit без ключа → код 3 и инструкция про READ-ONLY", () => {
  const empty = mkdtempSync(join(tmpdir(), "nalog-bybit-empty-"));
  const r = run(["bybit", "trades"], { env: { NALOG_CONFIG_DIR: empty } });
  assert.equal(r.status, 3);
  assert.match(JSON.parse(r.stderr).error.message, /READ-ONLY|read-only/);
});

test("bybit trades --from без --to → код 6 ДО сети", () => {
  const r = run(["bybit", "trades", "--from", "2026-11-01"], { env: { BYBIT_API_KEY: "K", BYBIT_API_SECRET: "S" } });
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /--from и --to/);
});

test("bybit неизвестная подкоманда → код 6", () => {
  const r = run(["bybit", "order"], { env: { BYBIT_API_KEY: "K", BYBIT_API_SECRET: "S" } });
  assert.equal(r.status, 6);
});
