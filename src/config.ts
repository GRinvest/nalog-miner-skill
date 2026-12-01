/**
 * Где живут ключ и локальное состояние.
 *
 * Ключ НИКОГДА не лежит в репозитории: только ~/.config/nalog/api.key (0600)
 * или переменная окружения NALOG_API_KEY. Здесь же хранится незавершённый
 * запрос (pending) — чтобы повтор после сетевого сбоя не создал дубль сделки.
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

export function keyFilePath(): string {
  return join(configDir(), "api.key");
}

export function baseUrl(override?: string): string {
  const raw = override || process.env.NALOG_API_URL || DEFAULT_BASE_URL;
  return raw.replace(/\/+$/, "");
}

export interface KeyInfo {
  key: string | null;
  source: "env" | "file" | "none";
  path: string | null;
  mode: string | null;
}

export function resolveKey(): KeyInfo {
  const path = keyFilePath();
  const env = process.env.NALOG_API_KEY?.trim();
  if (env) return { key: env, source: "env", path: null, mode: null };
  if (existsSync(path)) {
    const key = readFileSync(path, "utf8").trim();
    const mode = (statSync(path).mode & 0o777).toString(8).padStart(3, "0");
    if (key) return { key, source: "file", path, mode };
  }
  return { key: null, source: "none", path, mode: null };
}

export function ensureConfigDir(): string {
  const dir = configDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Записывает ключ с правами 0600. Значение ключа не возвращается и не печатается. */
export function saveKey(key: string): string {
  const dir = ensureConfigDir();
  const path = join(dir, "api.key");
  writeFileSync(path, `${key.trim()}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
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

/** Локальный журнал запросов: без тел и без ключей, только факт и исход. */
export function appendHistory(entry: Record<string, unknown>): void {
  try {
    ensureConfigDir();
    appendFileSync(join(configDir(), "history.jsonl"), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch {
    // журнал не критичен: отсутствие прав на запись не должно ломать запрос
  }
}

// --- Bybit и будущие биржи: ключи сервисов живут рядом, вне репозитория ---

export interface ServiceCreds {
  apiKey: string;
  apiSecret: string;
}

export function bybitCredsPath(): string {
  return join(configDir(), "bybit.json");
}

export interface BybitKeyInfo {
  creds: ServiceCreds | null;
  source: "env" | "file" | "none";
  path: string | null;
  mode: string | null;
}

export function resolveBybitCreds(): BybitKeyInfo {
  const path = bybitCredsPath();
  const envKey = process.env.BYBIT_API_KEY?.trim();
  const envSecret = process.env.BYBIT_API_SECRET?.trim();
  if (envKey && envSecret) {
    return { creds: { apiKey: envKey, apiSecret: envSecret }, source: "env", path: null, mode: null };
  }
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<ServiceCreds>;
      const mode = (statSync(path).mode & 0o777).toString(8).padStart(3, "0");
      if (parsed.apiKey && parsed.apiSecret) {
        return {
          creds: { apiKey: parsed.apiKey, apiSecret: parsed.apiSecret },
          source: "file",
          path,
          mode,
        };
      }
    } catch {
      // повреждённый файл трактуем как отсутствие ключа
    }
  }
  return { creds: null, source: "none", path, mode: null };
}

/** Записывает пару ключей Bybit с правами 0600. Секрет не возвращается и не печатается. */
export function saveBybitCreds(creds: ServiceCreds): string {
  ensureConfigDir();
  const path = bybitCredsPath();
  const payload = { apiKey: creds.apiKey.trim(), apiSecret: creds.apiSecret.trim() };
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}
