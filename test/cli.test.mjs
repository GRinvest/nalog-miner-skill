import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/src/cli.js", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "nalog-cli-"));

function run(args, { input = "", env = {} } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    input,
    encoding: "utf8",
    env: { ...process.env, NALOG_CONFIG_DIR: dir, NALOG_API_KEY: "", ...env },
  });
}

test("version отдаёт JSON с версией контракта", () => {
  const r = run(["version"]);
  assert.equal(r.status, 0);
  const body = JSON.parse(r.stdout);
  assert.equal(body.api, "1.2.0");
  assert.ok(body.package);
});

test("help печатает команды и коды выхода", () => {
  const r = run(["help"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /nalog doctor/);
  assert.match(r.stdout, /nalog retry/);
  assert.match(r.stdout, /Коды выхода/);
});

test("нет ключа — код 3 и понятная инструкция", () => {
  const r = run(["me"]);
  assert.equal(r.status, 3);
  const err = JSON.parse(r.stderr).error;
  assert.match(err.message, /key set/);
});

test("add без тела — код 6", () => {
  const r = run(["add", "journal"], { env: { NALOG_API_KEY: "cb_live_test" } });
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /тело запроса/);
});

test("невалидный JSON — код 6", () => {
  const r = run(["add", "journal", "--json", "{oops}"], { env: { NALOG_API_KEY: "cb_live_test" } });
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /невалидный JSON/);
});

test("тело проверяется до отправки: количество числом — код 6", () => {
  const r = run(
    ["add", "journal", "--json", '{"opDate":"2026-12-01","type":"mining","quantity":32}'],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /строкой/);
});

test("dry-run не ходит в сеть и показывает запрос", () => {
  const r = run(
    ["add", "journal", "--json", '{"opDate":"2026-12-01","type":"mining","assetId":1,"quantity":"32","rateUsdt":"1.9","rateCbr":"82"}', "--dry-run"],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(r.status, 0);
  const body = JSON.parse(r.stdout);
  assert.equal(body.dryRun, true);
  assert.equal(body.method, "POST");
  assert.match(body.url, /\/journal$/);
  assert.match(body.idempotencyKey, /^[0-9a-f-]{36}$/);
});

test("delete без --yes — код 6", () => {
  const r = run(["delete", "journal", "1"], { env: { NALOG_API_KEY: "cb_live_test" } });
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /--yes/);
});

test("неизвестный ресурс и команда — код 6", () => {
  assert.equal(run(["list", "coins"], { env: { NALOG_API_KEY: "cb_live_test" } }).status, 6);
  assert.equal(run(["frobnicate"]).status, 6);
  assert.equal(run(["get", "journal", "abc"], { env: { NALOG_API_KEY: "cb_live_test" } }).status, 6);
  assert.equal(run(["cbr-rate", "01-12-2026"], { env: { NALOG_API_KEY: "cb_live_test" } }).status, 6);
});

test("key set кладёт ключ с правами 600 и не печатает его", () => {
  const secret = "cb_live_UNIT_TEST_VALUE";
  const r = run(["key", "set"], { input: `${secret}\n` });
  assert.equal(r.status, 0);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.equal(body.mode, "600");
  assert.equal((statSync(body.path).mode & 0o777).toString(8), "600");
  assert.equal(JSON.parse(readFileSync(body.path, "utf8")).nalog.apiKey, secret);
  assert.ok(!r.stdout.includes(secret), "ключ не должен попадать в stdout");
});

test("key set отвергает ключ не того вида", () => {
  const r = run(["key", "set"], { input: "sk-something-else\n" });
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /cb_live_/);
});

test("pending пуст — retry ничего не отправляет", () => {
  const r = run(["retry"], { env: { NALOG_API_KEY: "cb_live_test" } });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).pending, null);
});
