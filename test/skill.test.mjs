import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/src/cli.js", import.meta.url));
const cfg = () => mkdtempSync(join(tmpdir(), "nalog-cfg-"));

function run(args, cfgDir) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, NALOG_CONFIG_DIR: cfgDir ?? cfg(), NALOG_API_KEY: "" },
  });
}

test("schema journal: fields with required by operation type", () => {
  const r = run(["schema", "journal"]);
  assert.equal(r.status, 0, r.stderr);
  const body = JSON.parse(r.stdout);
  assert.equal(body.resource, "journal");
  const toWallet = body.fields.find((f) => f.field === "toWalletId");
  assert.deepEqual(toWallet.required, ["mining"]);
  assert.match(toWallet.note, /list wallets/);
  const txid = body.fields.find((f) => f.field === "txid");
  assert.deepEqual(txid.required, ["mining"]);
  const kind = body.fields.find((f) => f.field === "type");
  assert.match(kind.type, /mining\|fiat/);
  assert.equal(run(["schema", "unknown"]).status, 6);
});

test("skill install copies the tree into a workspace", () => {
  const ws = mkdtempSync(join(tmpdir(), "nalog-ws-"));
  const r = run(["skill", "install", "--workspace", ws]);
  assert.equal(r.status, 0, r.stderr);
  const body = JSON.parse(r.stdout);
  for (const rel of [
    "SKILL.md",
    "api/openapi.json",
    "integrations/ankr/README.md",
    "install/openclaw.md",
    "README.md",
    "CHANGELOG.md",
  ]) {
    assert.ok(existsSync(join(body.dest, rel)), rel);
  }
  assert.equal(run(["skill", "install"]).status, 6);
  assert.equal(run(["skill", "install", "--workspace", "/nonexistent-nalog-ws"]).status, 6);
});
