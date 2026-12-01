/**
 * Контракт берётся из api/openapi.json — снимка, снятого с прода.
 * Никаких продублированных вручную списков полей: валидация читает схему,
 * поэтому расхождение «CLI vs API» ловится сразу, а не в проде.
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

interface OpenApiSpec {
  info: { version: string };
  paths: Record<string, unknown>;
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
  power: { path: "/power", id: false, methods: ["GET", "POST"], draft: "PowerDraft" },
};

export function resourceNames(): string[] {
  return Object.keys(RESOURCES);
}

export function resource(name: string): ResourceSpec {
  const r = RESOURCES[name];
  if (!r) {
    throw new UsageError(`неизвестный ресурс «${name}». Доступны: ${resourceNames().join(", ")}`);
  }
  return r;
}

export function assertMethod(name: string, method: string): ResourceSpec {
  const r = resource(name);
  if (!r.methods.includes(method)) {
    throw new UsageError(`ресурс «${name}» не поддерживает ${method}. Доступны: ${r.methods.join(", ")}`);
  }
  return r;
}

export function parseId(raw: string | undefined): number {
  if (!raw || !/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new UsageError(`нужен числовой id (>0), получено: ${raw ?? "ничего"}`);
  }
  return Number(raw);
}

/** Проверяет тело по схеме контракта: обязательные поля, типы, перечисления, лишние ключи. */
export function validateDraft(resourceName: string, body: unknown): Record<string, unknown> {
  const r = resource(resourceName);
  if (!r.draft) throw new UsageError(`ресурс «${resourceName}» не принимает тело запроса`);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new UsageError("тело должно быть JSON-объектом");
  }
  const schema = spec().components.schemas[r.draft];
  if (!schema) throw new UsageError(`в контракте нет схемы ${r.draft}`);
  const props = schema.properties ?? {};
  const input = body as Record<string, unknown>;

  const extra = Object.keys(input).filter((k) => !(k in props));
  if (extra.length > 0) {
    throw new UsageError(
      `неизвестные поля: ${extra.join(", ")}. Допустимы: ${Object.keys(props).join(", ")}`,
    );
  }

  const missing = (schema.required ?? []).filter((k) => {
    const v = input[k];
    return v === undefined || v === null || v === "";
  });
  if (missing.length > 0) {
    throw new UsageError(`не хватает обязательных полей: ${missing.join(", ")}`);
  }

  for (const [k, v] of Object.entries(input)) {
    if (v === undefined || v === null) continue;
    const p = props[k];
    if (!p) continue;
    if (p.enum && !p.enum.includes(v)) {
      throw new UsageError(`поле ${k}: допустимы ${p.enum.join(" | ")}, получено ${JSON.stringify(v)}`);
    }
    if (p.type === "string" && typeof v !== "string") {
      const hint = typeof v === "number" ? ' — суммы и количества передаются строками, например "32.5"' : "";
      throw new UsageError(`поле ${k} должно быть строкой${hint}`);
    }
    if (p.type === "integer" && (typeof v !== "number" || !Number.isInteger(v))) {
      throw new UsageError(`поле ${k} должно быть целым числом`);
    }
  }
  return input;
}
