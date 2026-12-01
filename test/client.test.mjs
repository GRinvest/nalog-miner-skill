import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient, buildUrl } from "../dist/src/client.js";
import { EXIT } from "../dist/src/errors.js";

const dir = mkdtempSync(join(tmpdir(), "nalog-client-"));
process.env.NALOG_CONFIG_DIR = dir;

const BASE = "https://example.test/api/v1";
const KEY = "cb_live_test";

function reply(status, body, headers = {}) {
  return {
    ok: status < 400,
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  };
}

function client(fetchImpl, sleep = async () => {}) {
  return createClient({ key: KEY, baseUrl: BASE, fetchImpl, sleep, maxAttempts: 3 });
}

test("query собирается без пустых значений", () => {
  assert.equal(buildUrl(BASE, "/journal", { type: "mining", year: 2026, x: undefined }), `${BASE}/journal?type=mining&year=2026`);
  assert.equal(buildUrl(BASE, "/me"), `${BASE}/me`);
});

test("запись сама ставит Idempotency-Key и снимает pending после ответа", async () => {
  let init;
  const c = client(async (_url, i) => {
    init = i;
    assert.ok(existsSync(join(dir, "pending.json")), "pending пишется до отправки");
    return reply(201, { id: 7 });
  });
  const res = await c.post("/journal", { body: { opDate: "2026-12-01", type: "mining" } });
  assert.deepEqual(res, { id: 7 });
  assert.match(init.headers["idempotency-key"], /^[0-9a-f-]{36}$/);
  assert.equal(init.headers.authorization, `Bearer ${KEY}`);
  assert.equal(existsSync(join(dir, "pending.json")), false);
});

test("чтение не ставит Idempotency-Key", async () => {
  let init;
  await client(async (_u, i) => {
    init = i;
    return reply(200, { items: [] });
  }).get("/journal");
  assert.equal(init.headers["idempotency-key"], undefined);
});

test("422 — код 2 и человеческое сообщение сервера", async () => {
  const c = client(async () => reply(422, { error: { message: "Недостаточно PEARL на бирже" } }));
  await assert.rejects(
    () => c.post("/journal", { body: {} }),
    (e) => e.exit === EXIT.data && /Недостаточно PEARL/.test(e.message) && e.status === 422,
  );
});

test("401 — код 3, 403 — код 3, 429 после попыток — код 4", async () => {
  await assert.rejects(() => client(async () => reply(401, { error: { message: "ключ" } })).get("/me"), (e) => e.exit === EXIT.auth);
  await assert.rejects(() => client(async () => reply(403, { error: { message: "только чтение" } })).post("/journal", { body: {} }), (e) => e.exit === EXIT.auth);
  await assert.rejects(() => client(async () => reply(429, { error: { message: "лимит" } })).get("/me"), (e) => e.exit === EXIT.rate);
});

test("429 уважает Retry-After и повторяет", async () => {
  const waits = [];
  let n = 0;
  const c = client(
    async () => (++n === 1 ? reply(429, { error: { message: "лимит" } }, { "retry-after": "3" }) : reply(200, { ok: true })),
    async (ms) => waits.push(ms),
  );
  assert.deepEqual(await c.get("/me"), { ok: true });
  assert.deepEqual(waits, [3000]);
});

test("сетевой сбой записи: pending сохранён, исход неизвестен, ключ тот же", async () => {
  const c = client(async () => {
    throw new Error("socket hang up");
  });
  await assert.rejects(
    () => c.post("/journal", { body: { opDate: "2026-12-01", type: "mining" } }),
    (e) => e.exit === EXIT.unknown && /nalog retry/.test(e.message),
  );
  const pending = JSON.parse(readFileSync(join(dir, "pending.json"), "utf8"));
  assert.equal(pending.method, "POST");
  assert.equal(pending.path, "/journal");
  assert.match(pending.idempotencyKey, /^[0-9a-f-]{36}$/);

  // повтор с тем же ключом — сервер вернёт ту же запись, дубля не будет
  let seen;
  const retry = client(async (_u, i) => {
    seen = i;
    return reply(200, { id: 7 });
  });
  await retry.call(pending.method, pending.path, {
    body: pending.body,
    idempotencyKey: pending.idempotencyKey,
  });
  assert.equal(seen.headers["idempotency-key"], pending.idempotencyKey);
  assert.equal(existsSync(join(dir, "pending.json")), false);
});

test("5xx на записи — исход неизвестен, а не «ошибка сервера»", async () => {
  const c = client(async () => reply(503, { error: { message: "недоступен" } }));
  await assert.rejects(() => c.post("/journal", { body: {} }), (e) => e.exit === EXIT.unknown);
});

test("dry-run не отправляет запрос", async () => {
  let called = false;
  const c = client(async () => {
    called = true;
    return reply(201, {});
  });
  const res = await c.post("/journal", { body: { a: 1 }, dryRun: true });
  assert.equal(called, false);
  assert.equal(res.dryRun, true);
  assert.equal(res.method, "POST");
  assert.match(res.idempotencyKey, /^[0-9a-f-]{36}$/);
});

test("явный --idem используется как есть", async () => {
  let init;
  await client(async (_u, i) => {
    init = i;
    return reply(201, { id: 1 });
  }).post("/journal", { body: {}, idempotencyKey: "fixed-key-1" });
  assert.equal(init.headers["idempotency-key"], "fixed-key-1");
});
