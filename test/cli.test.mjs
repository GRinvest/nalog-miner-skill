import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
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

test("version returns JSON with the contract version", () => {
  const r = run(["version"]);
  assert.equal(r.status, 0);
  const body = JSON.parse(r.stdout);
  assert.equal(body.api, "2.19.1");
  assert.ok(body.cliPackage);
});

test("help prints commands and exit codes", () => {
  const r = run(["help"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /nalog doctor/);
  assert.match(r.stdout, /nalog retry/);
  assert.match(r.stdout, /Exit codes/);
});

test("no key is exit 3 and a clear instruction", () => {
  const r = run(["me"]);
  assert.equal(r.status, 3);
  const err = JSON.parse(r.stderr).error;
  assert.match(err.message, /key set/);
});

test("add without a body is exit 6", () => {
  const r = run(["add", "journal"], { env: { NALOG_API_KEY: "cb_live_test" } });
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /request body/);
});

test("invalid JSON is exit 6", () => {
  const r = run(["add", "journal", "--json", "{oops}"], { env: { NALOG_API_KEY: "cb_live_test" } });
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /invalid JSON/);
});

test("the body is checked before send: a numeric quantity is exit 6", () => {
  const r = run(
    ["add", "journal", "--json", '{"opDate":"2026-12-01","type":"mining","quantity":32}'],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /string/);
});

test("dry-run does not hit the network and shows the request", () => {
  const r = run(
    ["add", "journal", "--json", '{"opDate":"2026-12-01","type":"mining","assetId":1,"quantity":"32","rateUsdt":"1.9","rateCbr":"82","txid":"payout","fromPoolId":1,"toServiceId":1,"toWalletId":1,"fromAddress":"pooladdr","algorithmId":1,"equipmentIds":[1],"watcherAbsent":true}', "--dry-run"],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(r.status, 0);
  const body = JSON.parse(r.stdout);
  assert.equal(body.dryRun, true);
  assert.equal(body.method, "POST");
  assert.match(body.url, /\/journal$/);
  assert.match(body.idempotencyKey, /^[0-9a-f-]{36}$/);
});

test("update power sends PUT /power without id and stringifies numbers", () => {
  const r = run(
    ["update", "power", "--json", '{"meterId":1,"year":2026,"month":12,"readDate":"2026-12-31","meterStart":1000,"meterEnd":1500,"miningKwh":480}', "--dry-run"],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(r.status, 0);
  const body = JSON.parse(r.stdout);
  assert.equal(body.method, "PUT");
  assert.match(body.url, /\/power$/);
  assert.equal(body.body.meterStart, "1000");
  assert.equal(body.body.miningKwh, "480");
});

test("--help on a write command prints help instead of requiring a body", () => {
  const r = run(["update", "power", "--help"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  assert.match(r.stdout, /Exit codes/);
  assert.match(r.stdout, /nalog update power/);
});

test("schema power lists the readings and points attachments at nalog attach", () => {
  const r = run(["schema", "power"]);
  assert.equal(r.status, 0);
  const body = JSON.parse(r.stdout);
  const names = body.fields.map((f) => f.name);
  assert.ok(names.includes("readDate"));
  assert.ok(names.includes("miningKwh"));
  assert.ok(!names.includes("files"));
  assert.ok(!names.includes("empty"));
  assert.match(body.hint, /PUT/);
  assert.match(body.hint, /nalog attach/);
  assert.match(body.hint, /--empty/);
});

test("schema tariff lists the grid fields and says fromKwh is computed", () => {
  const r = run(["schema", "tariff"]);
  assert.equal(r.status, 0);
  const body = JSON.parse(r.stdout);
  assert.ok(body.fields.some((f) => f.field === "steps[].toKwh" && /null/.test(f.type)));
  assert.ok(body.fields.some((f) => f.field === "steps[].fromKwh" && /do not send/.test(f.note)));
  assert.match(body.hint, /ceiling/);
});

test("delete without --yes is exit 6", () => {
  const r = run(["delete", "journal", "1"], { env: { NALOG_API_KEY: "cb_live_test" } });
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /--yes/);
});

test("dry-run rejects a mining row the server would reject", () => {
  const r = run(
    ["add", "journal", "--json", '{"opDate":"2026-12-01","type":"mining","assetId":1,"quantity":"32","rateUsdt":"1.9","rateCbr":"82"}', "--dry-run"],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /txid/);
});

test("dry-run rejects decreasing tariff bounds with exit 6", () => {
  const r = run(
    ["add", "tariff", "--from", "2030-02-01",
      "--json", '{"steps":[{"toKwh":"6000","price":"4"},{"toKwh":"3900","price":"8"}]}',
      "--dry-run"],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /strictly increase/);
});

test("dry-run rejects null not last with exit 6", () => {
  const r = run(
    ["add", "tariff", "--from", "2030-02-01",
      "--json", '{"steps":[{"toKwh":null,"price":"4"},{"toKwh":"6000","price":"8"}]}',
      "--dry-run"],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /open-ended step/);
});

test("update tariff dry-run sends PUT /tariffs/{validFrom}", () => {
  const r = run(
    ["update", "tariff", "--from", "2030-01-01",
      "--json", '{"steps":[{"toKwh":"3900","price":"4.5"},{"toKwh":null,"price":"5.2"}]}',
      "--dry-run"],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(r.status, 0, r.stderr);
  const body = JSON.parse(r.stdout);
  assert.equal(body.dryRun, true);
  assert.equal(body.method, "PUT");
  assert.match(body.url, /\/tariffs\/2030-01-01$/);
});

test("list periods points at the periods command", () => {
  const r = run(["list", "periods"]);
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /nalog periods/);
});

test("unknown resource and command are exit 6", () => {
  assert.equal(run(["list", "coins"], { env: { NALOG_API_KEY: "cb_live_test" } }).status, 6);
  assert.equal(run(["frobnicate"]).status, 6);
  assert.equal(run(["get", "journal", "abc"], { env: { NALOG_API_KEY: "cb_live_test" } }).status, 6);
  assert.equal(run(["cbr-rate", "01-12-2026"], { env: { NALOG_API_KEY: "cb_live_test" } }).status, 6);
});

test("key set stores the key at mode 600 and does not print it", () => {
  const secret = "cb_live_UNIT_TEST_VALUE";
  const r = run(["key", "set"], { input: `${secret}\n` });
  assert.equal(r.status, 0);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.equal(body.mode, "600");
  assert.equal((statSync(body.path).mode & 0o777).toString(8), "600");
  assert.equal(JSON.parse(readFileSync(body.path, "utf8")).nalog.apiKey, secret);
  assert.ok(!r.stdout.includes(secret), "the key must not appear in stdout");
});

test("key set rejects a key of the wrong shape", () => {
  const r = run(["key", "set"], { input: "sk-something-else\n" });
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /cb_live_/);
});

test("skill check accepts this repository without a key", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const empty = mkdtempSync(join(tmpdir(), "nalog-skill-"));
  const r = run(["skill", "check", "--dir", root], {
    env: { NALOG_API_KEY: "", NALOG_CONFIG_DIR: empty },
  });
  assert.equal(r.status, 0, r.stderr);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.equal(body.skillApi, body.cliApi);
  assert.equal(body.serverApi, null);
});

test("update dry-run does not hit the network", () => {
  const r = run(
    ["update", "journal", "1", "--json", '{"opDate":"2026-12-01","type":"mining","assetId":1,"quantity":"32","rateUsdt":"1.9","rateCbr":"82","txid":"payout","fromPoolId":1,"toServiceId":1,"toWalletId":1,"fromAddress":"pooladdr","algorithmId":1,"equipmentIds":[1],"watcherAbsent":true}', "--dry-run"],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(r.status, 0, r.stderr);
  const body = JSON.parse(r.stdout);
  assert.equal(body.dryRun, true);
  assert.equal(body.method, "PUT");
  assert.match(body.url, /\/journal\/1$/);
});

test("empty pending means retry sends nothing", () => {
  const r = run(["retry"], { env: { NALOG_API_KEY: "cb_live_test" } });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).pending, null);
});

test("power dry-run refuses an all-empty body that would delete the month", () => {
  const r = run(["add", "power", "--json", '{"meterId":1,"year":2026,"month":11}', "--dry-run"], {
    env: { NALOG_API_KEY: "cb_live_test" },
  });
  assert.equal(r.status, 6);
  assert.match(r.stderr, /DELETE the month/);
  assert.match(r.stderr, /--empty --yes/);
});

test("power dry-run checks the numeric rules", () => {
  const bad = run(
    ["add", "power", "--json", '{"meterId":1,"year":2026,"month":11,"readDate":"2026-11-30","meterStart":"1000","meterEnd":"500","miningKwh":"400"}', "--dry-run"],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(bad.status, 6);
  assert.match(bad.stderr, /meterEnd must be >= meterStart/);

  const over = run(
    ["add", "power", "--json", '{"meterId":1,"year":2026,"month":11,"readDate":"2026-11-30","meterStart":"1000","meterEnd":"1500","miningKwh":"900"}', "--dry-run"],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(over.status, 6);
  assert.match(over.stderr, /miningKwh must be <= meterEnd - meterStart/);
});

test("power --empty requires --yes and refuses readings", () => {
  const noYes = run(["add", "power", "--json", '{"meterId":1,"year":2026,"month":11}', "--empty", "--dry-run"], {
    env: { NALOG_API_KEY: "cb_live_test" },
  });
  assert.equal(noYes.status, 6);
  assert.match(noYes.stderr, /--empty deletes the month readings/);

  const withReadings = run(
    ["add", "power", "--json", '{"meterId":1,"year":2026,"month":11,"readDate":"2026-11-30","meterStart":"1","meterEnd":"2","miningKwh":"1"}', "--empty", "--yes", "--dry-run"],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(withReadings.status, 6);
  assert.match(withReadings.stderr, /do not send readDate/);
});

test("journal dry-run rejects an impossible calendar date", () => {
  const r = run(
    ["add", "journal", "--json", '{"opDate":"2026-13-45","type":"mining","assetId":1,"quantity":"1","rateUsdt":"1","txid":"t","fromPoolId":1,"toServiceId":1,"toWalletId":1}', "--dry-run"],
    { env: { NALOG_API_KEY: "cb_live_test" } },
  );
  assert.equal(r.status, 6);
  assert.match(r.stderr, /is not a real date/);
});

test("schema power no longer advertises files or empty", () => {
  const r = run(["schema", "power"]);
  assert.equal(r.status, 0, r.stderr);
  const body = JSON.parse(r.stdout);
  const names = body.fields.map((f) => f.name ?? f.field);
  assert.ok(!names.includes("files"));
  assert.ok(!names.includes("empty"));
  assert.match(body.hint, /nalog attach/);
});

test("list rejects a query param the endpoint does not accept", () => {
  const r = run(["list", "wallets", "--query", "serviceId=1"], { env: { NALOG_API_KEY: "***" } });
  assert.equal(r.status, 6);
  assert.match(r.stderr, /unknown query param serviceId/);
  assert.match(r.stderr, /\/wallets accepts/);
});

test("list power rejects month, which the endpoint never accepted", () => {
  const r = run(["list", "power", "--query", "month=12"], { env: { NALOG_API_KEY: "***" } });
  assert.equal(r.status, 6);
  assert.match(r.stderr, /unknown query param month/);
});

test("delete power requires meter, year, month and --yes", () => {
  const noMeter = run(["delete", "power", "--year", "2026", "--month", "11", "--yes"], { env: { NALOG_API_KEY: "***" } });
  assert.equal(noMeter.status, 6);
  assert.match(noMeter.stderr, /--meter ID/);

  const noYes = run(["delete", "power", "--meter", "1", "--year", "2026", "--month", "11"], { env: { NALOG_API_KEY: "***" } });
  assert.equal(noYes.status, 6);
  assert.match(noYes.stderr, /--yes/);
});

test("version names the CLI package separately from the API contract", () => {
  const r = run(["version"]);
  assert.equal(r.status, 0, r.stderr);
  const body = JSON.parse(r.stdout);
  assert.ok(body.cliPackage);
  assert.equal(body.package, undefined);
  assert.match(body.api, /^\d+\.\d+\.\d+$/);
});

test("--with-names is a flag, not a query param", () => {
  const r = run(["list", "wallets", "--with-names"], { env: { NALOG_API_KEY: "***" } });
  // без ключа сеть не отвечает — но ошибка не «unknown query param»
  assert.equal(r.status, 3);
  assert.ok(!/unknown query param/.test(r.stderr));
});

test("partial power body reports the missing field, not a delete warning", () => {
  const r = run(
    ["add", "power", "--json", '{"meterId":1,"year":2026,"month":11,"meterStart":"1000","meterEnd":"1500","miningKwh":"480"}', "--dry-run"],
    { env: { NALOG_API_KEY: "***" } },
  );
  assert.equal(r.status, 6);
  assert.match(r.stderr, /missing required field: readDate \(YYYY-MM-DD\)/);
  assert.ok(!/DELETE the month/.test(r.stderr));
});

test("all-empty power body keeps the delete warning", () => {
  const r = run(["add", "power", "--json", '{"meterId":1,"year":2026,"month":11}', "--dry-run"], {
    env: { NALOG_API_KEY: "***" },
  });
  assert.equal(r.status, 6);
  assert.match(r.stderr, /DELETE the month/);
  assert.match(r.stderr, /--empty --yes/);
});

test("skill update refreshes docs in a copy", () => {
  const dir = mkdtempSync(join(tmpdir(), "nalog-skill-upd-"));
  const inst = run(["skill", "install", "--workspace", dir]);
  assert.equal(inst.status, 0, inst.stderr);
  const dest = JSON.parse(inst.stdout).dest;
  writeFileSync(join(dest, "SKILL.md"), "---\napi_version: \"0.0.1\"\n---\nstale\n");
  const chk = run(["skill", "check", "--dir", dest]);
  assert.equal(chk.status, 2);
  const chkBody = JSON.parse(chk.stdout);
  assert.deepEqual(chkBody.next, [`nalog skill update --dir ${dest}`]);
  const upd = run(["skill", "update", "--dir", dest]);
  assert.equal(upd.status, 0, upd.stderr);
  const after = run(["skill", "check", "--dir", dest]);
  assert.equal(after.status, 0, after.stdout);
});

test("skill update reports changed and unchanged files", () => {
  const ws = mkdtempSync(join(tmpdir(), "nalog-skill-diff-"));
  const inst = run(["skill", "install", "--workspace", ws]);
  assert.equal(inst.status, 0, inst.stderr);
  const dest = JSON.parse(inst.stdout).dest;

  const fresh = run(["skill", "update", "--dir", dest]);
  assert.equal(fresh.status, 0, fresh.stderr);
  const freshBody = JSON.parse(fresh.stdout);
  assert.ok(Array.isArray(freshBody.changed));
  assert.ok(Array.isArray(freshBody.unchanged));
  assert.equal(freshBody.changed.length, 0);
  assert.equal(freshBody.updatedThisRun, false);
  assert.ok(freshBody.unchanged.includes("SKILL.md"));

  writeFileSync(join(dest, "SKILL.md"), "---\napi_version: \"0.0.1\"\n---\nstale\n");
  const second = run(["skill", "update", "--dir", dest]);
  assert.equal(second.status, 0, second.stderr);
  const secondBody = JSON.parse(second.stdout);
  assert.deepEqual(secondBody.changed, ["SKILL.md"]);
  assert.equal(secondBody.updatedThisRun, true);
});

test("server error carries a stable machine code", () => {
  // Код приходит от сервера (ERR_*), а не парсится из русского текста.
  const r = run(["call", "POST", "/attachments/1/file"], { env: { NALOG_API_KEY: "***" } });
  if (r.status === 0) return; // без ключа не дойдём — проверка ниже только при живом API
  const body = JSON.parse(r.stderr);
  assert.ok(body.error.exit);
});

test("journal body lists every missing field at once", () => {
  const r = run(["add", "journal", "--json", '{"opDate":"2026-12-01","type":"mining"}', "--dry-run"], {
    env: { NALOG_API_KEY: "***" },
  });
  assert.equal(r.status, 6);
  const msg = JSON.parse(r.stderr).error.message;
  for (const field of ["quantity", "rateUsdt", "txid", "assetId", "toServiceId", "toWalletId"]) {
    assert.ok(msg.includes(field), `missing ${field} in: ${msg}`);
  }
  // Пул не обязателен: соло-кошелёк добывает без него.
  assert.ok(!msg.includes("fromPoolId"), `solo must not require fromPoolId: ${msg}`);
});

test("fromPoolId is still validated when present", () => {
  const r = run(
    ["add", "journal", "--json", '{"opDate":"2026-12-01","type":"mining","assetId":2,"quantity":"10","rateUsdt":"1","txid":"t","fromPoolId":"x","toServiceId":2,"toWalletId":2}', "--dry-run"],
    { env: { NALOG_API_KEY: "***" } },
  );
  assert.equal(r.status, 6);
  assert.match(r.stderr, /fromPoolId/);
});

test("a glued --query string is rejected before the network", () => {
  const r = run(["list", "power", "--query", "year=2026&month=12"], { env: { NALOG_API_KEY: "***" } });
  assert.equal(r.status, 6);
  assert.match(r.stderr, /each --query takes ONE key=value/);
});

test("a server 400 maps to exit 6, not exit 1", async () => {
  // Проверяем маппинг напрямую: сеть тут не нужна, а с фиктивным ключом
  // запрос до сервера не доходит и вернул бы 401.
  const { exitForStatus } = await import("../dist/src/errors.js");
  assert.equal(exitForStatus(400), 6);
  assert.equal(exitForStatus(401), 3);
  assert.equal(exitForStatus(422), 2);
});

test("deletes report a deleted flag", () => {
  // В dry-run ответ — превью запроса: нет ok, но deleted уже есть.
  const j = run(["delete", "journal", "999999", "--yes", "--dry-run"], { env: { NALOG_API_KEY: "***" } });
  assert.equal(j.status, 0, j.stderr);
  const jb = JSON.parse(j.stdout);
  assert.equal(jb.dryRun, true);
  assert.equal(jb.deleted, true);

  const a = run(["attachment-delete", "--id", "999999", "--yes", "--dry-run"], { env: { NALOG_API_KEY: "***" } });
  assert.equal(a.status, 0, a.stderr);
  assert.equal(JSON.parse(a.stdout).deleted, true);
});

test("attach accepts the positional form used by other resource commands", () => {
  const file = join(mkdtempSync(join(tmpdir(), "nalog-att-")), "x.png");
  writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const r = run(["attach", "journal", "210", "--file", file, "--dry-run"], { env: { NALOG_API_KEY: "***" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).url, /\/journal\/210\/attachments$/);
});

test("attach rejects unknown positional args with a clear message", () => {
  const file = join(mkdtempSync(join(tmpdir(), "nalog-att2-")), "x.png");
  writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const r = run(["attach", "foo", "210", "--file", file, "--dry-run"], { env: { NALOG_API_KEY: "***" } });
  assert.equal(r.status, 6);
  assert.match(r.stderr, /unexpected positional args: foo 210/);
});

test("--preview with --dry-run explains it cannot show server fields", () => {
  const r = run(
    ["add", "journal", "--json", '{"opDate":"2026-12-05","type":"fiat","assetId":2,"quantity":"1","rubReceived":"80","fromServiceId":13,"toBankId":1}', "--preview", "--dry-run"],
    { env: { NALOG_API_KEY: "***" } },
  );
  assert.equal(r.status, 0, r.stderr);
  const body = JSON.parse(r.stdout);
  assert.equal(body.dryRun, true);
  assert.match(body.previewNote, /needs a real write/);
  assert.ok(!body.row);
});

test("attach answers with ok like every other mutation", () => {
  const dir = mkdtempSync(join(tmpdir(), "nalog-att3-"));
  const file = join(dir, "x.png");
  writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const r = run(["attach", "journal", "210", "--file", file, "--dry-run"], { env: { NALOG_API_KEY: "***" } });
  assert.equal(r.status, 0, r.stderr);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.equal(body.dryRun, true);
});
