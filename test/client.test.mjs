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

test("query is built without empty values", () => {
  assert.equal(buildUrl(BASE, "/journal", { type: "mining", year: 2026, x: undefined }), `${BASE}/journal?type=mining&year=2026`);
  assert.equal(buildUrl(BASE, "/me"), `${BASE}/me`);
});

test("a write sets Idempotency-Key itself and clears pending after the response", async () => {
  let init;
  const c = client(async (_url, i) => {
    init = i;
    assert.ok(existsSync(join(dir, "pending.json")), "pending is written before the request is sent");
    return reply(201, { id: 7 });
  });
  const res = await c.post("/journal", { body: { opDate: "2026-12-01", type: "mining" } });
  assert.deepEqual(res, { id: 7 });
  assert.match(init.headers["idempotency-key"], /^[0-9a-f-]{36}$/);
  assert.equal(init.headers.authorization, `Bearer ${KEY}`);
  assert.equal(existsSync(join(dir, "pending.json")), false);
});

test("a read does not set Idempotency-Key", async () => {
  let init;
  await client(async (_u, i) => {
    init = i;
    return reply(200, { items: [] });
  }).get("/journal");
  assert.equal(init.headers["idempotency-key"], undefined);
});

test("422 is exit 2 and keeps the server message", async () => {
  const c = client(async () => reply(422, { error: { message: "Недостаточно PEARL на бирже" } }));
  await assert.rejects(
    () => c.post("/journal", { body: {} }),
    (e) => e.exit === EXIT.data && /Недостаточно PEARL/.test(e.message) && e.status === 422,
  );
});

test("401 is exit 3, 403 is exit 3, 429 after retries is exit 4", async () => {
  await assert.rejects(() => client(async () => reply(401, { error: { message: "ключ" } })).get("/me"), (e) => e.exit === EXIT.auth);
  await assert.rejects(() => client(async () => reply(403, { error: { message: "только чтение" } })).post("/journal", { body: {} }), (e) => e.exit === EXIT.auth);
  await assert.rejects(() => client(async () => reply(429, { error: { message: "лимит" } })).get("/me"), (e) => e.exit === EXIT.rate);
});

test("429 honors Retry-After and retries", async () => {
  const waits = [];
  let n = 0;
  const c = client(
    async () => (++n === 1 ? reply(429, { error: { message: "лимит" } }, { "retry-after": "3" }) : reply(200, { ok: true })),
    async (ms) => waits.push(ms),
  );
  assert.deepEqual(await c.get("/me"), { ok: true });
  assert.deepEqual(waits, [3000]);
});

test("a write network failure keeps pending, outcome unknown, same key", async () => {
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

  // a retry with the same key returns the same row, no duplicate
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

test("5xx on a write is outcome unknown, not a server error", async () => {
  const c = client(async () => reply(503, { error: { message: "недоступен" } }));
  await assert.rejects(() => c.post("/journal", { body: {} }), (e) => e.exit === EXIT.unknown);
});

test("dry-run does not send the request", async () => {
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

test("an explicit --idem is used as given", async () => {
  let init;
  await client(async (_u, i) => {
    init = i;
    return reply(201, { id: 1 });
  }).post("/journal", { body: {}, idempotencyKey: "fixed-key-1" });
  assert.equal(init.headers["idempotency-key"], "fixed-key-1");
});
