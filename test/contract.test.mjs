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

test("версия навыка совпадает со снимком контракта", () => {
  const skill = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
  const m = skill.match(/^api_version:\s*"?([0-9.]+)"?/m);
  assert.ok(m, "в SKILL.md есть api_version");
  assert.equal(m[1], apiVersion());
});

test("валидная добыча проходит", () => {
  assert.deepEqual(validateDraft("journal", mining), mining);
});

test("не хватает обязательного поля — ошибка вызова", () => {
  const { opDate, ...rest } = mining;
  assert.throws(() => validateDraft("journal", rest), /opDate/);
});

test("количество числом — ошибка: суммы строками", () => {
  assert.throws(() => validateDraft("journal", { ...mining, quantity: 32 }), /строкой/);
});

test("неизвестное поле — ошибка со списком допустимых", () => {
  assert.throws(() => validateDraft("journal", { ...mining, qty: "32" }), /неизвестные поля/);
});

test("неверный тип операции — ошибка с перечислением", () => {
  assert.throws(() => validateDraft("journal", { ...mining, type: "sale" }), /mining/);
});

test("id должен быть целым", () => {
  assert.throws(() => validateDraft("journal", { ...mining, assetId: "1" }), /целым/);
  assert.equal(parseId("42"), 42);
  assert.throws(() => parseId("0"), /id/);
  assert.throws(() => parseId(undefined), /id/);
});

test("справочники и показания проверяются по своим схемам", () => {
  assert.throws(() => validateDraft("assets", { ticker: "PEARL" }), /fullName|network/);
  assert.deepEqual(
    validateDraft("assets", { ticker: "PEARL", fullName: "Pearl", network: "PEARL" }),
    { ticker: "PEARL", fullName: "Pearl", network: "PEARL" },
  );
  assert.throws(() => validateDraft("power", { meterId: 1 }), /year|month/);
  assert.throws(() => validateDraft("services", { name: "X", kind: "bank" }), /exchange|wallet/);
});

test("banks не принимает тело, power не имеет id", () => {
  assert.throws(() => validateDraft("banks", {}), /не принимает тело/);
  assert.equal(resource("power").id, false);
  assert.equal(resource("journal").id, true);
});

test("неизвестный ресурс — понятная ошибка", () => {
  assert.throws(() => resource("coins"), /неизвестный ресурс/);
});
