import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createClient } from "../dist/src/client.js";
import { EXIT } from "../dist/src/errors.js";

const dir = mkdtempSync(join(tmpdir(), "nalog-att-"));
process.env.NALOG_CONFIG_DIR = dir;

const BASE = "https://example.test/api/v1";
const KEY = "cb_live_test";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

function jsonReply(status, body) {
  return {
    ok: status < 400,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}
function binReply(status, bytes, ctype) {
  return {
    ok: status < 400,
    status,
    headers: { get: (k) => (k.toLowerCase() === "content-type" ? ctype : null) },
    text: async () => "",
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

test("download: bytes and content-type, authorized GET", async () => {
  let url, init;
  const c = createClient({ key: KEY, baseUrl: BASE, fetchImpl: async (u, i) => { url = u; init = i; return binReply(200, PNG, "image/png"); } });
  const r = await c.download("/attachments/7/file");
  assert.equal(url, BASE + "/attachments/7/file");
  assert.equal(init.method, "GET");
  assert.equal(init.headers.authorization, "Bearer " + KEY);
  assert.deepEqual(Buffer.from(r.bytes), PNG);
  assert.equal(r.contentType, "image/png");
});

test("download: 404 is exit 2", async () => {
  const c = createClient({ key: KEY, baseUrl: BASE, fetchImpl: async () => jsonReply(404, { error: { message: "Вложение не найдено" } }) });
  await assert.rejects(() => c.download("/attachments/99/file"), (e) => e.exit === EXIT.data);
});

test("attach: POST /journal/{id}/attachments with dataUrl and Idempotency-Key", async () => {
  let url, init;
  const c = createClient({ key: KEY, baseUrl: BASE, fetchImpl: async (u, i) => { url = u; init = i; return jsonReply(201, { id: 7 }); } });
  const body = { name: "chek.pdf", mime: "application/pdf", dataUrl: "data:application/pdf;base64,JVBERi0xLjQ=" };
  const r = await c.post("/journal/8/attachments", { body });
  assert.equal(url, BASE + "/journal/8/attachments");
  assert.equal(init.method, "POST");
  assert.ok(init.headers["idempotency-key"]);
  assert.deepEqual(JSON.parse(init.body), body);
  assert.equal(r.id, 7);
});

test("attach meter: year/month query is in the URL", async () => {
  let url;
  const c = createClient({ key: KEY, baseUrl: BASE, fetchImpl: async (u) => { url = u; return jsonReply(201, { id: 9 }); } });
  await c.post("/meters/3/attachments", { body: { name: "t.png", mime: "image/png", dataUrl: "data:image/png;base64,x" }, query: { year: "2026", month: "12" } });
  assert.equal(url, BASE + "/meters/3/attachments?year=2026&month=12");
});

// --- CLI (spawn, no network) ---
const CLI = fileURLToPath(new URL("../dist/src/cli.js", import.meta.url));
const cliDir = mkdtempSync(join(tmpdir(), "nalog-att-cli-"));
function run(args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, NALOG_CONFIG_DIR: cliDir, NALOG_API_KEY: "", ...env },
  });
}
const pngPath = join(cliDir, "tablo.png");
writeFileSync(pngPath, PNG);

test("attach without --file is exit 6", () => {
  const r = run(["attach", "--journal", "8"]);
  assert.equal(r.status, 6);
});

test("attach with both --journal and --meter is exit 6", () => {
  const r = run(["attach", "--journal", "8", "--meter", "3", "--file", pngPath]);
  assert.equal(r.status, 6);
});

test("attach --meter without --year/--month is exit 6", () => {
  const r = run(["attach", "--meter", "3", "--file", pngPath]);
  assert.equal(r.status, 6);
});

test("attach of a missing file is exit 6", () => {
  const r = run(["attach", "--journal", "8", "--file", join(cliDir, "net.pdf")]);
  assert.equal(r.status, 6);
});

test("attach of an unknown extension is exit 6", () => {
  const xyz = join(cliDir, "file.xyz");
  writeFileSync(xyz, PNG);
  const r = run(["attach", "--journal", "8", "--file", xyz]);
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /extension/);
});

test("attach of a file over 10 MB is exit 6", () => {
  const big = join(cliDir, "big.png");
  writeFileSync(big, Buffer.alloc(10_000_001, 1));
  const r = run(["attach", "--journal", "8", "--file", big]);
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /10 MB/);
});

test("attach --dry-run builds a dataUrl without the network", () => {
  const r = run(["attach", "--journal", "8", "--file", pngPath, "--dry-run"], { NALOG_API_KEY: KEY });
  assert.equal(r.status, 0);
  const d = JSON.parse(r.stdout);
  assert.equal(d.dryRun, true);
  assert.equal(d.method, "POST");
  assert.ok(d.url.endsWith("/journal/8/attachments"));
  assert.equal(d.body.mime, "image/png");
  assert.equal(d.body.name, "tablo.png");
  assert.ok(d.body.dataUrl.startsWith("data:image/png;base64,"));
  assert.equal(Buffer.from(d.body.dataUrl.split(",")[1], "base64").length, PNG.length);
});

test("attachment-file without --out is exit 6", () => {
  const r = run(["attachment-file", "--id", "7"], { NALOG_API_KEY: KEY });
  assert.equal(r.status, 6);
});

test("attachment-delete without --yes is exit 6", () => {
  const r = run(["attachment-delete", "--id", "7"], { NALOG_API_KEY: KEY });
  assert.equal(r.status, 6);
});

test("attachments without a target is exit 6", () => {
  const r = run(["attachments"]);
  assert.equal(r.status, 6);
});
