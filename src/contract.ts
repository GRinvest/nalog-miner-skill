/**
 * The contract comes from api/openapi.json — a snapshot taken from production.
 * No hand-copied field lists: validation reads the schema, so a CLI-vs-API
 * mismatch is caught here, not in production.
 */
import { readFileSync } from "node:fs";
import { UsageError } from "./errors.js";
import type { components } from "./api-types.js";

export type JournalDraft = components["schemas"]["JournalDraft"];
export type PowerDraft = components["schemas"]["PowerDraft"];

interface JsonSchema {
  type?: string;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, JsonSchema>;
}

interface PathParam {
  name: string;
  in: string;
}

interface OpenApiSpec {
  info: { version: string };
  paths: Record<string, { get?: { parameters?: PathParam[] } } | undefined>;
  components: { schemas: Record<string, JsonSchema> };
}

let cached: OpenApiSpec | null = null;

export function spec(): OpenApiSpec {
  if (!cached) {
    const url = new URL("../../api/openapi.json", import.meta.url);
    cached = JSON.parse(readFileSync(url, "utf8")) as OpenApiSpec;
  }
  return cached;
}

export function apiVersion(): string {
  return spec().info.version;
}

export interface ResourceSpec {
  path: string;
  id: boolean;
  methods: string[];
  draft?: string;
}

export const RESOURCES: Record<string, ResourceSpec> = {
  journal: { path: "/journal", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "JournalDraft" },
  assets: { path: "/assets", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "AssetDraft" },
  pools: { path: "/pools", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "PoolDraft" },
  services: { path: "/services", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "ServiceDraft" },
  wallets: { path: "/wallets", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "WalletDraft" },
  banks: { path: "/banks", id: false, methods: ["GET"] },
  meters: { path: "/meters", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "MeterDraft" },
  power: { path: "/power", id: false, methods: ["GET", "POST", "PUT"], draft: "PowerDraft" },
  tariffs: { path: "/tariffs", id: false, methods: ["GET", "POST"], draft: "TariffDraft" },
  equipment: { path: "/equipment", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "EquipmentDraft" },
  algorithms: { path: "/algorithms", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "AlgorithmDraft" },
  "equipment-algorithms": { path: "/equipment-algorithms", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "EquipmentAlgorithmDraft" },
  locations: { path: "/locations", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "LocationDraft" },
};

export function resourceNames(): string[] {
  return Object.keys(RESOURCES);
}

export function resource(name: string): ResourceSpec {
  const r = RESOURCES[name];
  if (!r) {
    if (name === "periods") {
      throw new UsageError("periods is not a list resource. Use: nalog periods");
    }
    throw new UsageError(`unknown resource "${name}". Available: ${resourceNames().join(", ")}`);
  }
  return r;
}

function positiveDecimal(value: unknown, field: string): number {
  if (typeof value !== "string" || !value.trim()) {
    throw new UsageError(`${field} is required and must be a string number`);
  }
  const n = Number(value.replace(",", "."));
  if (!Number.isFinite(n)) throw new UsageError(`${field} must be a number`);
  return n;
}

function needId(value: unknown, field: string): void {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new UsageError(`${field} is required (integer id)`);
  }
}

/**
 * Query keys an endpoint accepts, read from the contract. The server silently
 * ignores unknown keys, so the CLI must reject them: `list wallets --query
 * serviceId=1` used to return every wallet and exit 0.
 */
export function queryParams(template: string): string[] {
  const params = spec().paths[template]?.get?.parameters ?? [];
  return params.filter((p) => p.in === "query").map((p) => p.name);
}

/** Concrete path -> contract template, so `/power/month` and `/journal/42` both match. */
export function matchPath(concrete: string): string | null {
  const paths = Object.keys(spec().paths);
  if (paths.includes(concrete)) return concrete;
  for (const template of paths) {
    if (!template.includes("{")) continue;
    const re = new RegExp("^" + template.replace(/\{[^}]+\}/g, "[^/]+") + "$");
    if (re.test(concrete)) return template;
  }
  return null;
}

export function assertQuery(path: string, query: Record<string, unknown>): void {
  const template = matchPath(path);
  if (template == null) {
    throw new UsageError(`path not in the contract: ${path}`);
  }
  const allowed = queryParams(template);
  const used = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k]) => k);
  const bad = used.filter((k) => !allowed.includes(k));
  if (bad.length) {
    throw new UsageError(
      `unknown query param ${bad.join(", ")}; ${template} accepts ${allowed.length ? allowed.join(", ") : "no query params"}`,
    );
  }
}

/**
 * Rules the server enforces in prepareEntry and that do not need live catalogs.
 * Catalog membership (wallet belongs to service) still comes back as exit 2.
 * Swap txid is required only when sending from a wallet; without catalogs we
 * require it only if fromWalletId is set.
 */
export function assertJournalRules(body: Record<string, unknown>): void {
  const type = String(body.type ?? "");
  // Собираем ВСЕ проблемы, а не первую: иначе агент правит по одному полю
  // за круг и получает по ошибке на каждый заход.
  const problems: string[] = [];
  try {
    realDate(body.opDate, "opDate");
  } catch (e) {
    problems.push((e as Error).message);
  }
  const idOk = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v > 0;
  const numOk = (v: unknown) => {
    if (typeof v !== "string" || !v.trim()) return false;
    const n = Number(v.replace(",", "."));
    return Number.isFinite(n) && n > 0;
  };
  if (!numOk(body.quantity)) problems.push("quantity must be a string number greater than zero");

  if (type === "mining") {
    if (!numOk(body.rateUsdt)) problems.push("mining requires rateUsdt greater than zero");
    if (!String(body.txid ?? "").trim()) problems.push("mining requires txid — the payout txid goes into the tax report");
    // Пул необязателен: соло-кошелёк добывает без пула. Если пул указан —
    // он должен быть настоящим id, иначе сервер молча не поймёт, откуда выплата.
    const ids: Array<[string, unknown]> = [
      ["assetId", body.assetId],
      ["toServiceId", body.toServiceId],
      ["toWalletId", body.toWalletId],
    ];
    for (const [name, value] of ids) {
      if (!idOk(value)) problems.push(`${name} is required (integer id)`);
    }
    if (body.fromPoolId != null && !idOk(body.fromPoolId)) problems.push("fromPoolId must be an integer id when set (omit it for a solo wallet)");
    // Ниже — поля, без которых строка не годится для отчёта ФНС. В схеме они
    // необязательны для старых строк, но новая сделка обязана их нести,
    // иначе часы месяца не разложить, а АдрИдентифПул останется пустым.
    if (body.fromPoolId != null && !String(body.fromAddress ?? "").trim()) {
      problems.push("mining requires fromAddress — the pool payout address (АдрИдентифПул)");
    }
    if (!Array.isArray(body.equipmentIds) || (body.equipmentIds as unknown[]).length === 0) {
      problems.push("mining requires equipmentIds — at least one device that mined the coin");
    }
    if (!String(body.watcherUrl ?? "").trim() && body.watcherAbsent !== true) {
      problems.push("mining requires watcherUrl or watcherAbsent: true — the FNS wants either a pool stats link or an explicit 'no link'");
    }
  } else if (type === "fiat") {
    for (const [name, value] of [
      ["assetId", body.assetId],
      ["fromServiceId", body.fromServiceId],
      ["toBankId", body.toBankId],
    ] as Array<[string, unknown]>) {
      if (!idOk(value)) problems.push(`${name} is required (integer id)`);
    }
    if (!numOk(body.rubReceived)) problems.push("fiat requires rubReceived — the rubles actually received");
  } else {
    problems.push(`type must be "mining" or "fiat", got ${JSON.stringify(type)}`);
  }

  if (problems.length) {
    throw new UsageError(problems.length === 1 ? (problems[0] as string) : `journal body has ${problems.length} problems: ${problems.join("; ")}`);
  }
}

/** YYYY-MM-DD and a real calendar date — rejects 2026-13-45. */
export function realDate(value: unknown, field: string): string {
  const s = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new UsageError(`${field} must be YYYY-MM-DD`);
  }
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y as number, (m as number) - 1, d as number));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== (m as number) - 1 || dt.getUTCDate() !== d) {
    throw new UsageError(`${field} is not a real date: ${s}`);
  }
  return s;
}

/**
 * Power rules the server enforces in parsePower/savePowerCore.
 * An all-empty body DELETES the month, so requiring the four readings unless
 * the caller explicitly asked to clear prevents a silent data loss in dry-run.
 */
export function assertPowerRules(body: Record<string, unknown>, opts: { empty: boolean }): void {
  const read = (k: string) => String(body[k] ?? "").trim();
  if (opts.empty) {
    if (read("readDate") || read("meterStart") || read("meterEnd") || read("miningKwh")) {
      throw new UsageError("--empty clears the month: do not send readDate, meterStart, meterEnd or miningKwh");
    }
    return;
  }
  const fields = ["readDate", "meterStart", "meterEnd", "miningKwh"];
  const missing = fields.filter((k) => !read(k));
  if (missing.length === fields.length) {
    // Именно пустое тело сервер трактует как «удали месяц» — об этом и говорим.
    throw new UsageError(
      "an all-empty body would DELETE the month. To clear it on purpose pass --empty --yes, otherwise send all four readings",
    );
  }
  if (missing.length) {
    // Частичное тело — обычная забывчивость, а не угроза удаления.
    const list = missing.map((k) => (k === "readDate" ? "readDate (YYYY-MM-DD)" : k)).join(", ");
    throw new UsageError(`missing required field: ${list}. All four readings are needed: readDate, meterStart, meterEnd, miningKwh`);
  }
  realDate(read("readDate"), "readDate");
  const num = (k: string) => {
    const n = Number(read(k).replace(",", "."));
    if (!Number.isFinite(n)) throw new UsageError(`${k} must be a number`);
    return n;
  };
  const start = num("meterStart");
  const end = num("meterEnd");
  const mining = num("miningKwh");
  if (end < start) throw new UsageError("meterEnd must be >= meterStart");
  const used = end - start;
  if (mining < 0) throw new UsageError("miningKwh must be >= 0");
  if (mining > used) throw new UsageError(`miningKwh must be <= meterEnd - meterStart (${used})`);
}

export function assertMethod(name: string, method: string): ResourceSpec {
  const r = resource(name);
  if (!r.methods.includes(method)) {
    throw new UsageError(`resource "${name}" does not support ${method}. Available: ${r.methods.join(", ")}`);
  }
  return r;
}

export function parseId(raw: string | undefined): number {
  if (!raw || !/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new UsageError(`need a numeric id (>0), got: ${raw ?? "nothing"}`);
  }
  return Number(raw);
}

/** Validates a body against the contract schema: required fields, types, enums, extra keys. */
export function validateDraft(resourceName: string, body: unknown): Record<string, unknown> {
  const r = resource(resourceName);
  if (!r.draft) throw new UsageError(`resource "${resourceName}" does not accept a request body`);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new UsageError("body must be a JSON object");
  }
  const schema = spec().components.schemas[r.draft];
  if (!schema) throw new UsageError(`contract has no schema ${r.draft}`);
  const props = schema.properties ?? {};
  const input = body as Record<string, unknown>;

  const extra = Object.keys(input).filter((k) => !(k in props));
  if (extra.length > 0) {
    throw new UsageError(
      `unknown fields: ${extra.join(", ")}. Allowed: ${Object.keys(props).join(", ")}`,
    );
  }

  const missing = (schema.required ?? []).filter((k) => {
    const v = input[k];
    return v === undefined || v === null || v === "";
  });
  if (missing.length > 0) {
    throw new UsageError(`missing required fields: ${missing.join(", ")}`);
  }

  for (const [k, v] of Object.entries(input)) {
    if (v === undefined || v === null) continue;
    const p = props[k];
    if (!p) continue;
    if (p.enum && !p.enum.includes(v)) {
      throw new UsageError(`field ${k}: allowed ${p.enum.join(" | ")}, got ${JSON.stringify(v)}`);
    }
    if (p.type === "string" && typeof v !== "string") {
      const hint = typeof v === "number" ? ' — amounts and quantities are strings, for example "32.5"' : "";
      throw new UsageError(`field ${k} must be a string${hint}`);
    }
    if (p.type === "integer" && (typeof v !== "number" || !Number.isInteger(v))) {
      throw new UsageError(`field ${k} must be an integer`);
    }
  }
  return input;
}
