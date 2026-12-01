/**
 * Bybit — первая биржевая интеграция. ТОЛЬКО ЧТЕНИЕ.
 *
 * Что умеет: история сделок (execution/list), история вводов (deposit/query-record),
 * история выводов (withdraw/query-record) и проверка ключа (user/query-api).
 * Чего НЕ умеет и не будет уметь: торговать, выводить, переводить. В коде нет
 * ни одного POST-пути — белый список ниже это гарантирует структурно.
 *
 * Ключ просим у человека ТОЛЬКО read-only (без прав торговли/вывода/переводов).
 * Каждая команда данных сначала проверяет ключ через query-api и отказывает,
 * если ключ не read-only или имеет любые права записи.
 *
 * Бизнес-логики здесь нет: курсы, FIFO, налоги и остатки считает сервер
 * бухгалтерии. Этот модуль — тонкий транспорт: подпись, страницы, окна дат.
 */
import { createHmac } from "node:crypto";
import { ApiError, EXIT, UsageError, exitForStatus } from "../../src/errors.js";

export const BYBIT_BASE = "https://api.bybit.com";
export const RECV_WINDOW = "5000";
const DAY_MS = 86_400_000;

/** Жёсткий белый список: только эти GET-пути. Всё остальное — отказ. */
export const READ_PATHS = [
  "/v5/user/query-api",
  "/v5/execution/list",
  "/v5/asset/deposit/query-record",
  "/v5/asset/withdraw/query-record",
] as const;

const READ_SET = new Set<string>(READ_PATHS);

export interface BybitCreds {
  apiKey: string;
  apiSecret: string;
}

export interface BybitGetOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxAttempts?: number;
  timeoutMs?: number;
  recvWindow?: string;
  baseUrl?: string;
}

export function bybitBaseUrl(override?: string): string {
  const raw = override || process.env.BYBIT_API_URL || BYBIT_BASE;
  return raw.replace(/\/+$/, "");
}

/** Подпись GET: HMAC_SHA256(timestamp + apiKey + recvWindow + queryString), lowercase hex. */
export function signRequest(
  timestamp: string,
  apiKey: string,
  recvWindow: string,
  queryString: string,
  apiSecret: string,
): string {
  return createHmac("sha256", apiSecret)
    .update(timestamp + apiKey + recvWindow + queryString)
    .digest("hex");
}

export function buildQuery(params: Record<string, string | number | undefined>): string {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
}

/** Bybit retCode → код выхода. Текст retMsg отдаём как есть. */
export function exitForRetCode(retCode: number): number {
  // неверный ключ / подпись / права / IP / истёкший ключ
  if ([10003, 10004, 10005, 10007, 10010, 10024, 33004].includes(retCode)) return EXIT.auth;
  // лимиты
  if ([10006, 10018].includes(retCode)) return EXIT.rate;
  // ошибка параметров запроса
  if (retCode === 10001) return EXIT.data;
  // всё прочее (включая 10002 timestamp expired, 10016 service error) — внутренняя
  return EXIT.internal;
}

interface Envelope {
  retCode?: number;
  retMsg?: string;
  result?: unknown;
  raw?: string;
}

export async function bybitGet<T = unknown>(
  path: string,
  params: Record<string, string | number | undefined>,
  creds: BybitCreds,
  opts: BybitGetOptions = {},
): Promise<T> {
  if (!READ_SET.has(path)) {
    throw new UsageError(
      `Bybit-интеграция только для чтения: путь «${path}» не разрешён. ` +
        `Разрешены только: ${READ_PATHS.join(", ")}. Торговать/выводить этот код не умеет.`,
    );
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const maxAttempts = opts.maxAttempts ?? 3;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const recvWindow = opts.recvWindow ?? RECV_WINDOW;
  const base = bybitBaseUrl(opts.baseUrl);
  const qs = buildQuery(params);
  const url = `${base}${path}${qs ? `?${qs}` : ""}`;

  let lastErr = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const timestamp = String(now());
    const sign = signRequest(timestamp, creds.apiKey, recvWindow, qs, creds.apiSecret);
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "GET",
        headers: {
          "X-BAPI-API-KEY": creds.apiKey,
          "X-BAPI-TIMESTAMP": timestamp,
          "X-BAPI-RECV-WINDOW": recvWindow,
          "X-BAPI-SIGN": sign,
          accept: "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
      if (attempt < maxAttempts) {
        await sleep(500 * attempt);
        continue;
      }
      throw new ApiError(0, `Bybit: сеть недоступна (${lastErr})`, EXIT.unknown);
    }

    if (res.status === 429 && attempt < maxAttempts) {
      const raw = Number(res.headers.get("retry-after") ?? "2");
      const wait = Number.isFinite(raw) ? Math.min(30, Math.max(1, raw)) : 2;
      await sleep(wait * 1000);
      continue;
    }
    if (res.status >= 500 && attempt < maxAttempts) {
      await sleep(500 * attempt);
      continue;
    }

    const text = await res.text();
    let data: Envelope | null = null;
    try {
      data = text ? (JSON.parse(text) as Envelope) : null;
    } catch {
      data = { raw: text };
    }

    if (res.status === 403) {
      throw new ApiError(
        403,
        "Bybit вернул 403: IP в запрещённой локации (US/материковый Китай) либо ключ без доступа. " +
          "Нужен выход в поддерживаемой стране и корректный read-only ключ.",
        EXIT.auth,
      );
    }
    if (!res.ok) {
      throw new ApiError(
        res.status,
        data?.retMsg ?? `HTTP ${res.status}`,
        exitForStatus(res.status),
      );
    }
    const retCode = data?.retCode;
    if (retCode !== 0) {
      throw new ApiError(
        res.status,
        `Bybit retCode ${retCode}: ${data?.retMsg ?? "неизвестная ошибка"}`,
        exitForRetCode(Number(retCode)),
      );
    }
    return data?.result as T;
  }
  throw new ApiError(0, lastErr || "Bybit: запрос не выполнен", EXIT.internal);
}

export interface KeyInfoResult {
  readOnly?: number;
  permissions?: Record<string, unknown>;
  note?: string;
  userID?: number;
  ips?: string[];
  [k: string]: unknown;
}

/**
 * Ключ обязан быть read-only (readOnly=1) и БЕЗ каких-либо прав записи.
 * Bybit «Read-Only» ключ не даёт выбрать права — все массивы permissions пусты.
 * Если есть хоть одно право (торговля/вывод/перевод) — отказываем.
 */
export function assertReadOnly(info: KeyInfoResult): void {
  if (info.readOnly !== 1) {
    throw new ApiError(
      403,
      "Ключ Bybit НЕ read-only (readOnly=0). Интеграция работает только с ключами без прав записи. " +
        "Создай в Bybit → API Management ключ типа Read-Only и передай его.",
      EXIT.auth,
    );
  }
  const perms = info.permissions ?? {};
  const granted: string[] = [];
  for (const [group, arr] of Object.entries(perms)) {
    if (Array.isArray(arr) && arr.length > 0) granted.push(`${group}: ${arr.join(", ")}`);
  }
  if (granted.length > 0) {
    throw new ApiError(
      403,
      `Ключ Bybit помечен read-only, но имеет права: ${granted.join("; ")}. ` +
        "Нужен ключ БЕЗ прав торговли/вывода/переводов. Создай чистый Read-Only ключ.",
      EXIT.auth,
    );
  }
}

/** Проверка ключа перед любой командой данных. Один вызов query-api на команду. */
export async function preflightReadOnly(
  creds: BybitCreds,
  opts: BybitGetOptions = {},
): Promise<KeyInfoResult> {
  const info = await bybitGet<KeyInfoResult>("/v5/user/query-api", {}, creds, opts);
  assertReadOnly(info);
  return info;
}

export interface PageOptions extends BybitGetOptions {
  limit?: number;
  maxPages?: number;
}

export interface PagedRows {
  rows: unknown[];
  pages: number;
  truncated: boolean;
}

/** Cursor-пагинация: тянем все страницы до пустого nextPageCursor или до maxPages. */
export async function fetchAllRows(
  path: string,
  params: Record<string, string | number | undefined>,
  creds: BybitCreds,
  opts: PageOptions = {},
): Promise<PagedRows> {
  const maxPages = opts.maxPages ?? 50;
  const rows: unknown[] = [];
  let cursor: string | undefined;
  let pages = 0;
  for (;;) {
    const q: Record<string, string | number | undefined> = { ...params };
    if (cursor) q.cursor = cursor;
    const result = await bybitGet<{
      list?: unknown[];
      rows?: unknown[];
      nextPageCursor?: string;
    }>(path, q, creds, opts);
    const batch = result?.list ?? result?.rows ?? [];
    rows.push(...batch);
    pages++;
    const next = result?.nextPageCursor;
    if (!next) return { rows, pages, truncated: false };
    if (pages >= maxPages) return { rows, pages, truncated: true };
    cursor = next;
  }
}

export function parseDate(s: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new UsageError(`дата должна быть ГГГГ-ММ-ДД, получено: ${s}`);
  }
  const t = Date.parse(`${s}T00:00:00Z`);
  if (!Number.isFinite(t)) throw new UsageError(`невалидная дата: ${s}`);
  return t;
}

export interface Window {
  startTime: number;
  endTime: number;
}

/**
 * Разбивает диапазон на окна не длиннее maxSpanMs.
 * Сделки: endTime-startTime <= 7 дней. Вводы/выводы: < 30 дней (берём 29 с запасом).
 * Это транспортная нарезка под лимиты API, не бизнес-логика.
 */
export function chunkWindows(from: number, to: number, maxSpanMs: number): Window[] {
  if (to < from) throw new UsageError("--to раньше --from");
  const out: Window[] = [];
  let start = from;
  for (;;) {
    const end = Math.min(start + maxSpanMs, to);
    out.push({ startTime: start, endTime: end });
    if (end >= to) break;
    start = end + 1;
  }
  return out;
}

export const TRADE_WINDOW_MS = 7 * DAY_MS;
export const ASSET_WINDOW_MS = 29 * DAY_MS;

export const TRADE_CATEGORIES = ["spot", "linear", "inverse", "option"] as const;
export type TradeCategory = (typeof TRADE_CATEGORIES)[number];

export function assertCategory(c: string): TradeCategory {
  if (!(TRADE_CATEGORIES as readonly string[]).includes(c)) {
    throw new UsageError(`--category должен быть одним из: ${TRADE_CATEGORIES.join(", ")}`);
  }
  return c as TradeCategory;
}

export function assertWithdrawType(v: string): number {
  if (!["0", "1", "2"].includes(v)) {
    throw new UsageError("--withdraw-type: 0 (on-chain), 1 (off-chain), 2 (все)");
  }
  return Number(v);
}
