import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  signRequest,
  buildQuery,
  ourbitGet,
  fetchAllPages,
  timeRange,
  exitForCode,
  READ_PATHS,
} from "../../dist/integrations/ourbit/ourbit.js";
import { EXIT } from "../../dist/src/errors.js";

const CREDS = { apiKey: "TESTKEY", apiSecret: "TESTSECRET" };

function reply(status, body, headers = {}) {
  return {
    ok: status < 400,
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  };
}

function stub(body, status = 200, capture = null) {
  return async (url) => {
    if (capture) capture.url = url;
    return reply(status, body);
  };
}

test("signature is HMAC_SHA256(secret, whole query string), lowercase hex", () => {
  const q = "symbol=BTCUSDT&timestamp=1761552000123";
  const expected = createHmac("sha256", "TESTSECRET").update(q).digest("hex");
  assert.equal(signRequest(q, "TESTSECRET"), expected);
  assert.match(signRequest(q, "TESTSECRET"), /^[0-9a-f]{64}$/);
});

test("query string is deterministic and skips empty values", () => {
  assert.equal(
    buildQuery({ coin: "USDT", limit: 100, startTime: undefined, status: "" }),
    "coin=USDT&limit=100",
  );
});

test("signature covers every parameter, not just the timestamp", () => {
  const seen = {};
  const fetchImpl = async (url) => {
    seen.url = url;
    return reply(200, []);
  };
  return ourbitGet("/api/v3/myTrades", { symbol: "BTCUSDT" }, CREDS, { fetchImpl, now: () => 1761552000123 })
    .then(() => {
      const u = new URL(seen.url);
      const sig = u.searchParams.get("signature");
      const query = seen.url.split("?")[1].replace(/&signature=.*$/, "");
      assert.equal(sig, createHmac("sha256", CREDS.apiSecret).update(query).digest("hex"));
      assert.ok(query.includes("symbol=BTCUSDT"));
      assert.ok(query.includes("timestamp=1761552000123"));
    });
});

test("header carries the key under X-OURBIT-APIKEY", async () => {
  let headers = null;
  const fetchImpl = async (_url, init) => {
    headers = init.headers;
    return reply(200, []);
  };
  await ourbitGet("/api/v3/myTrades", { symbol: "BTCUSDT" }, CREDS, { fetchImpl });
  assert.equal(headers["X-OURBIT-APIKEY"], "TESTKEY");
});

test("read-only allowlist refuses unknown paths before the network", async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    return reply(200, []);
  };
  await assert.rejects(
    () => ourbitGet("/api/v3/order", {}, CREDS, { fetchImpl }),
    (e) => e.exit === EXIT.usage,
  );
  assert.equal(called, false);
  assert.ok(READ_PATHS.includes("/api/v3/myTrades"));
});

test("a history endpoint returns a bare array", async () => {
  const rows = [{ id: "1", price: "1.5", qty: "10" }];
  const out = await ourbitGet("/api/v3/myTrades", { symbol: "BTCUSDT" }, CREDS, { fetchImpl: stub(rows) });
  assert.deepEqual(out, rows);
});

test("a disabled path is refused before the network", async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    return reply(200, []);
  };
  await assert.rejects(
    () => ourbitGet("/api/v3/capital/deposit/hisrec", {}, CREDS, { fetchImpl }),
    (e) => e.exit === EXIT.usage,
  );
  assert.equal(called, false);
});

test("code 700007 (no permission) is an auth failure", async () => {
  await assert.rejects(
    () => ourbitGet("/api/v3/myTrades", { symbol: "BTCUSDT" }, CREDS, { fetchImpl: stub({ code: 700007, msg: "No permission to access the endpoint." }, 400) }),
    (e) => e.exit === EXIT.auth && /700007/.test(e.message) && /permission/i.test(e.message),
  );
});

test("code 700002 (bad signature) is an auth failure", () => {
  assert.equal(exitForCode(700002), EXIT.auth);
  assert.equal(exitForCode(700007), EXIT.auth);
});

test("timeRange maps YYYY-MM-DD to ms with end of day inclusive", () => {
  const r = timeRange("2026-11-01", "2026-11-30");
  assert.equal(r.startTime, Date.parse("2026-11-01T00:00:00Z"));
  assert.equal(r.endTime, Date.parse("2026-11-30T00:00:00Z") + 86_400_000 - 1);
  assert.deepEqual(timeRange(undefined, undefined), {});
});

test("paging stops on a short batch and reports truncation", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    const page = Number(new URL(url).searchParams.get("page"));
    return reply(200, page === 1 ? [{ a: 1 }, { a: 2 }] : []);
  };
  const res = await fetchAllPages("/api/v3/myTrades", { symbol: "BTCUSDT" }, CREDS, { fetchImpl, limit: 2, maxPages: 5 });
  assert.equal(res.rows.length, 2);
  assert.equal(res.truncated, false);
  assert.equal(calls, 2);
});
