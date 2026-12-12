/**
 * Where keys and local state live.
 *
 * ALL keys for ALL services live in ONE file ~/.config/nalog/keys.json (0600):
 * one section per service ("nalog", "bybit", ...). New integrations add a
 * section here. Keys NEVER live in the repository.
 * Legacy files (api.key, bybit.json) are read as a fallback and absorbed
 * into keys.json on write — so one file remains.
 *
 * An unfinished request (pending) is stored here too — so a retry after a
 * network failure does not create a duplicate row.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";

export const DEFAULT_BASE_URL = "https://nalogminer.ru/api/v1";
export const KEY_PREFIX = "cb_live_";

export function configDir(): string {
  const override = process.env.NALOG_CONFIG_DIR;
  if (override) return override;
  const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(xdg, "nalog");
}

/** Single key file for every service. */
export function keysFilePath(): string {
  return join(configDir(), "keys.json");
}

export function baseUrl(override?: string): string {
  const raw = override || process.env.NALOG_API_URL || DEFAULT_BASE_URL;
  return raw.replace(/\/+$/, "");
}

export function ensureConfigDir(): string {
  const dir = configDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

type KeysFile = Record<string, Record<string, string>>;

function readKeysFile(): KeysFile {
  const path = keysFilePath();
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as KeysFile;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeKeysFile(data: KeysFile): void {
  ensureConfigDir();
  const path = keysFilePath();
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

function modeOf(path: string): string | null {
  return existsSync(path) ? (statSync(path).mode & 0o777).toString(8).padStart(3, "0") : null;
}

export interface KeyInfo {
  key: string | null;
  source: "env" | "file" | "none";
  path: string | null;
  mode: string | null;
}

/** Accounting key (nalog section): env → keys.json → legacy api.key. */
export function resolveKey(): KeyInfo {
  const env = process.env.NALOG_API_KEY?.trim();
  if (env) return { key: env, source: "env", path: null, mode: null };
  const unified = readKeysFile().nalog?.apiKey?.trim();
  if (unified) {
    return { key: unified, source: "file", path: keysFilePath(), mode: modeOf(keysFilePath()) };
  }
  const legacy = join(configDir(), "api.key");
  if (existsSync(legacy)) {
    const key = readFileSync(legacy, "utf8").trim();
    if (key) return { key, source: "file", path: legacy, mode: modeOf(legacy) };
  }
  return { key: null, source: "none", path: keysFilePath(), mode: null };
}

/** Writes the accounting key into keys.json (0600); legacy api.key is absorbed. */
export function saveKey(key: string): string {
  const keys = readKeysFile();
  keys.nalog = { ...(keys.nalog ?? {}), apiKey: key.trim() };
  writeKeysFile(keys);
  const legacy = join(configDir(), "api.key");
  if (existsSync(legacy)) unlinkSync(legacy);
  return keysFilePath();
}

export interface Pending {
  idempotencyKey: string;
  method: string;
  path: string;
  body: unknown;
  at: string;
}

function pendingPath(): string {
  return join(configDir(), "pending.json");
}

export function readPending(): Pending | null {
  const path = pendingPath();
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Pending;
  } catch {
    return null;
  }
}

export function writePending(p: Pending): void {
  ensureConfigDir();
  writeFileSync(pendingPath(), JSON.stringify(p, null, 2), { mode: 0o600 });
}

export function clearPending(): void {
  const path = pendingPath();
  if (existsSync(path)) unlinkSync(path);
}

/** Local request log: no bodies and no keys, only the fact and the outcome. */
export function appendHistory(entry: Record<string, unknown>): void {
  try {
    ensureConfigDir();
    appendFileSync(join(configDir(), "history.jsonl"), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch {
    // the log is not critical: a write-permission failure must not break the request
  }
}

// --- Integrations: every service key lives in the same keys.json, one section each ---

export interface ServiceCreds {
  apiKey: string;
  apiSecret: string;
}

export interface BybitKeyInfo {
  creds: ServiceCreds | null;
  source: "env" | "file" | "none";
  path: string | null;
  mode: string | null;
}

/** Bybit keys (bybit section): env → keys.json → legacy bybit.json. */
export function resolveBybitCreds(): BybitKeyInfo {
  const envKey = process.env.BYBIT_API_KEY?.trim();
  const envSecret = process.env.BYBIT_API_SECRET?.trim();
  if (envKey && envSecret) {
    return { creds: { apiKey: envKey, apiSecret: envSecret }, source: "env", path: null, mode: null };
  }
  const b = readKeysFile().bybit;
  if (b?.apiKey && b?.apiSecret) {
    return {
      creds: { apiKey: b.apiKey, apiSecret: b.apiSecret },
      source: "file",
      path: keysFilePath(),
      mode: modeOf(keysFilePath()),
    };
  }
  const legacy = join(configDir(), "bybit.json");
  if (existsSync(legacy)) {
    try {
      const p = JSON.parse(readFileSync(legacy, "utf8")) as Partial<ServiceCreds>;
      if (p.apiKey && p.apiSecret) {
        return {
          creds: { apiKey: p.apiKey, apiSecret: p.apiSecret },
          source: "file",
          path: legacy,
          mode: modeOf(legacy),
        };
      }
    } catch {
      // a corrupt file is treated as no key
    }
  }
  return { creds: null, source: "none", path: keysFilePath(), mode: null };
}

/** Writes Bybit keys into keys.json (0600); legacy bybit.json is absorbed. */
export function saveBybitCreds(creds: ServiceCreds): string {
  const keys = readKeysFile();
  keys.bybit = { apiKey: creds.apiKey.trim(), apiSecret: creds.apiSecret.trim() };
  writeKeysFile(keys);
  const legacy = join(configDir(), "bybit.json");
  if (existsSync(legacy)) unlinkSync(legacy);
  return keysFilePath();
}

export interface SafetradeKeyInfo {
  creds: ServiceCreds | null;
  source: "env" | "file" | "none";
  path: string | null;
  mode: string | null;
}

/** SafeTrade keys (safetrade section): env → keys.json. */
export function resolveSafetradeCreds(): SafetradeKeyInfo {
  const envKey = process.env.SAFETRADE_API_KEY?.trim();
  const envSecret = process.env.SAFETRADE_API_SECRET?.trim();
  if (envKey && envSecret) {
    return { creds: { apiKey: envKey, apiSecret: envSecret }, source: "env", path: null, mode: null };
  }
  const s = readKeysFile().safetrade;
  if (s?.apiKey && s?.apiSecret) {
    return {
      creds: { apiKey: s.apiKey, apiSecret: s.apiSecret },
      source: "file",
      path: keysFilePath(),
      mode: modeOf(keysFilePath()),
    };
  }
  return { creds: null, source: "none", path: keysFilePath(), mode: null };
}

/** Writes SafeTrade keys into keys.json (0600), safetrade section. */
export function saveSafetradeCreds(creds: ServiceCreds): string {
  const keys = readKeysFile();
  keys.safetrade = { apiKey: creds.apiKey.trim(), apiSecret: creds.apiSecret.trim() };
  writeKeysFile(keys);
  return keysFilePath();
}

export interface OurbitKeyInfo {
  creds: ServiceCreds | null;
  source: "env" | "file" | "none";
  path: string | null;
  mode: string | null;
}

/** Ourbit keys (ourbit section): env → keys.json. */
export function resolveOurbitCreds(): OurbitKeyInfo {
  const envKey = process.env.OURBIT_API_KEY?.trim();
  const envSecret = process.env.OURBIT_API_SECRET?.trim();
  if (envKey && envSecret) {
    return { creds: { apiKey: envKey, apiSecret: envSecret }, source: "env", path: null, mode: null };
  }
  const o = readKeysFile().ourbit;
  if (o?.apiKey && o?.apiSecret) {
    return {
      creds: { apiKey: o.apiKey, apiSecret: o.apiSecret },
      source: "file",
      path: keysFilePath(),
      mode: modeOf(keysFilePath()),
    };
  }
  return { creds: null, source: "none", path: keysFilePath(), mode: null };
}

/** Writes Ourbit keys into keys.json (0600), ourbit section. */
export function saveOurbitCreds(creds: ServiceCreds): string {
  const keys = readKeysFile();
  keys.ourbit = { apiKey: creds.apiKey.trim(), apiSecret: creds.apiSecret.trim() };
  writeKeysFile(keys);
  return keysFilePath();
}

export interface AnkrKeyInfo {
  key: string | null;
  source: "env" | "file" | "none";
  path: string | null;
  mode: string | null;
}

/** Ankr API key (ankr section): env → keys.json. apiKey only, no secret. */
export function resolveAnkrKey(): AnkrKeyInfo {
  const env = process.env.ANKR_API_KEY?.trim();
  if (env) return { key: env, source: "env", path: null, mode: null };
  const a = readKeysFile().ankr;
  if (a?.apiKey) {
    return { key: a.apiKey, source: "file", path: keysFilePath(), mode: modeOf(keysFilePath()) };
  }
  return { key: null, source: "none", path: keysFilePath(), mode: null };
}

/** Writes the Ankr API key into keys.json (0600), ankr section. */
export function saveAnkrKey(apiKey: string): string {
  const keys = readKeysFile();
  keys.ankr = { apiKey: apiKey.trim() };
  writeKeysFile(keys);
  return keysFilePath();
}

/** Which services are configured (no key values) — for `nalog keys`. */
export function listConfiguredServices(): Array<{ service: string; source: string; fields: string[] }> {
  const out: Array<{ service: string; source: string; fields: string[] }> = [];
  const nalog = resolveKey();
  if (nalog.key) out.push({ service: "nalog", source: nalog.source, fields: ["apiKey"] });
  const bybit = resolveBybitCreds();
  if (bybit.creds) out.push({ service: "bybit", source: bybit.source, fields: ["apiKey", "apiSecret"] });
  const safetrade = resolveSafetradeCreds();
  if (safetrade.creds) out.push({ service: "safetrade", source: safetrade.source, fields: ["apiKey", "apiSecret"] });
  const ourbit = resolveOurbitCreds();
  if (ourbit.creds) out.push({ service: "ourbit", source: ourbit.source, fields: ["apiKey", "apiSecret"] });
  const ankr = resolveAnkrKey();
  if (ankr.key) out.push({ service: "ankr", source: ankr.source, fields: ["apiKey"] });
  for (const [name, val] of Object.entries(readKeysFile())) {
    if (name === "nalog" || name === "bybit" || name === "safetrade" || name === "ourbit" || name === "ankr") continue;
    if (val && typeof val === "object" && Object.keys(val).length > 0) {
      out.push({ service: name, source: "file", fields: Object.keys(val) });
    }
  }
  return out;
}
