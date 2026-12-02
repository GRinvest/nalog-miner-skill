import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { bands, pickGrid, previewPower } from "../dist/src/tariffs.js";

const CLI = fileURLToPath(new URL("../dist/src/cli.js", import.meta.url));

const grids = [
  {
    validFrom: "2026-01-01",
    steps: [
      { fromKwh: "0", toKwh: "3000", price: "3" },
      { fromKwh: "3001", toKwh: null, price: "4" },
    ],
  },
  {
    validFrom: "2027-01-01",
    steps: [
      { fromKwh: "0", toKwh: "3000", price: "4.5" },
      { fromKwh: "3001", toKwh: null, price: "5.2" },
    ],
  },
];

test("pickGrid: month is priced by the grid effective at its end", () => {
  assert.equal(pickGrid(grids, 2026, 12)?.validFrom, "2026-01-01");
  assert.equal(pickGrid(grids, 2027, 1)?.validFrom, "2027-01-01");
  assert.equal(pickGrid([], 2026, 12), null);
});

test("bands: 4500 kWh across two tiers (3000*3 + 1500*4)", () => {
  const list = bands(4500, grids[0].steps);
  assert.equal(list.length, 2);
  assert.equal(list[0].kwh, "3000.000");
  assert.equal(list[0].costRub, "9000.00");
  assert.equal(list[1].kwh, "1500.000");
  assert.equal(list[1].costRub, "6000.00");
});

test("previewPower: no grid for the month means zero cost with a note", () => {
  const p = previewPower([], { year: 2026, month: 11, meterStart: "100", meterEnd: "600" });
  assert.ok(p);
  assert.equal(p.costRub, "0.00");
  assert.equal(p.tariffValidFrom, null);
  assert.match(String(p.note), /no tariff grid/);
});

test("previewPower: new grid does not change an earlier month", () => {
  const november = previewPower(grids, { year: 2026, month: 11, meterStart: "0", meterEnd: "4500" });
  const january = previewPower(grids, { year: 2027, month: 1, meterStart: "0", meterEnd: "4500" });
  assert.equal(november?.tariffValidFrom, "2026-01-01");
  assert.equal(november?.costRub, "15000.00");
  assert.equal(january?.tariffValidFrom, "2027-01-01");
  assert.equal(january?.costRub, "21300.00");
});

function run(args, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "nalog-tariff-"));
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, NALOG_CONFIG_DIR: dir, NALOG_API_KEY: "", ...env },
  });
}

test("delete tariff requires --from and --yes", () => {
  const missingFrom = run(["delete", "tariff", "--yes"]);
  assert.equal(missingFrom.status, 6);
  assert.match(missingFrom.stderr, /--from/);

  const missingYes = run(["delete", "tariff", "--from", "2027-01-01"]);
  assert.equal(missingYes.status, 6);
  assert.match(missingYes.stderr, /--yes/);
});

test("add tariff without a body fails locally with exit 6", () => {
  const r = run(["add", "tariff"]);
  assert.equal(r.status, 6);
  assert.match(r.stderr, /request body required/);
});
