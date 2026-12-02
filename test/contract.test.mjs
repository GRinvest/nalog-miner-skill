import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { apiVersion, parseId, resource, validateDraft } from "../dist/src/contract.js";

const mining = {
  opDate: "2026-12-01",
  type: "mining",
  assetId: 1,
  toServiceId: 1,
  quantity: "32",
  rateUsdt: "1.92",
  rateCbr: "82.2732",
};

test("skill version matches the contract snapshot", () => {
  const skill = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
  const m = skill.match(/^api_version:\s*"?([0-9.]+)"?/m);
  assert.ok(m, "SKILL.md has api_version");
  assert.equal(m[1], apiVersion());
});

test("a valid mining row passes", () => {
  assert.deepEqual(validateDraft("journal", mining), mining);
});

test("a missing required field is a usage error", () => {
  const { opDate, ...rest } = mining;
  assert.throws(() => validateDraft("journal", rest), /opDate/);
});

test("a numeric quantity is an error: amounts are strings", () => {
  assert.throws(() => validateDraft("journal", { ...mining, quantity: 32 }), /string/);
});

test("an unknown field is an error that lists the allowed fields", () => {
  assert.throws(() => validateDraft("journal", { ...mining, qty: "32" }), /unknown fields/);
});

test("a bad operation type is an error that lists the allowed types", () => {
  assert.throws(() => validateDraft("journal", { ...mining, type: "sale" }), /mining/);
});

test("id must be an integer", () => {
  assert.throws(() => validateDraft("journal", { ...mining, assetId: "1" }), /integer/);
  assert.equal(parseId("42"), 42);
  assert.throws(() => parseId("0"), /id/);
  assert.throws(() => parseId(undefined), /id/);
});

test("catalogs and meter readings are checked against their own schemas", () => {
  assert.throws(() => validateDraft("assets", { ticker: "PEARL" }), /fullName|network/);
  assert.deepEqual(
    validateDraft("assets", { ticker: "PEARL", fullName: "Pearl", network: "PEARL" }),
    { ticker: "PEARL", fullName: "Pearl", network: "PEARL" },
  );
  assert.throws(() => validateDraft("power", { meterId: 1 }), /year|month/);
  assert.throws(() => validateDraft("services", { name: "X", kind: "bank" }), /exchange|wallet/);
});

test("banks does not accept a body, power has no id", () => {
  assert.throws(() => validateDraft("banks", {}), /does not accept a request body/);
  assert.equal(resource("power").id, false);
  assert.equal(resource("journal").id, true);
});

test("an unknown resource is a clear error", () => {
  assert.throws(() => resource("coins"), /unknown resource/);
});
