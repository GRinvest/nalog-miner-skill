/**
 * SafeTrade (safe.trade) — биржевая интеграция. ТОЛЬКО ЧТЕНИЕ.
 *
 * Что умеет: история сделок (market/trades), история вводов (account/deposits),
 * история выводов (account/withdraws), проверка ключа (account/members/me).
 * Чего НЕ умеет: торговать, выводить, переводить. В коде белый список из 4
 * GET-путей; POST-эндпоинтов (orders, withdraws, cancel) здесь нет структурно.
 *
 * Контракт: публичный swagger https://safe.trade/api/v2/trade/public/swagger.json
 * (basePath /api/v2); операционные факты — в README.md этой папки.
 * Auth: X-Auth-Apikey (kid), X-Auth-Nonce (Unix ms), X-Auth-Signature =
 * hex(HMAC-SHA256(secret, nonce + kid)). Nonce одноразовый: повтор того же
 * nonce сервер отклоняет (authz.invalid_nonce), поэтому КАЖДАЯ попытка
 * (включая ретраи) получает свежий строго возрастающий nonce.
 *
 * У SafeTrade нет эндпоинта прав ключа (аналога Bybit query-api), поэтому
 * read-only проверяется не префлайтом, а структурой: только GET из списка.
 * Ключ просим у человека с минимальными правами и IP-whitelist.
 *
 * Бизнес-логики нет: курсы, FIFO, налоги считает сервер бухгалтерии.
 */
import { createHmac } from "node:crypto";
import { ApiError, EXIT, UsageError, exitForStatus } from "../../src/errors.js";

export const SAFETRADE_BASE = "https://safe.trade/api/v2";

/** Жёсткий белый список: только эти GET-пути. Всё остальное — отказ до сети. */
export const READ_PATHS = [
  "/trade/account/members/me",
  "/trade/market/trades",
  "/trade/account/deposits",
  "/trade/account/withdraws",
] as const;

const READ_SET = new Set<string>(READ_PATHS);

export interface SafetradeCreds {
  apiKey: string;
  apiSecret: string;
}

export interface SafetradeGetOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxAttempts?: number;
  timeoutMs?: number;
  baseUrl?: string;
}

export function safetradeBaseUrl(override?: string): string {
  const raw = override || process.env.SAFETRADE_API_URL || SAFETRADE_BASE;
  return raw.replace(/\/+$/, "");
}

/** Подпись: HMAC_SHA256(secret, nonce + kid), lowercase hex. Без разделителя. */
export function signRequest(nonce: string, kid: string, apiSecret: string): string {
  return createHmac("sha256", apiSecret).update(nonce + kid).digest("hex");
}

export function buildQuery(params: Record<string, string | number | undefined>): string {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
}

/** Strictly increasing nonce: повтор nonce сервер отклоняет (replay protection). */
let lastNonce = 0;
function nextNonce(now: () => number): string {
  const n = Math.max(now(), lastNonce + 1);
  lastNonce = n;
  return String(n);
}

/** Тестовый сброс счётчика nonce (только для тестов). */
export function resetNonce(): void {
  lastNonce = 0;
}

function errorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    if (Array.isArray(o.errors) && o.errors.length > 0) return o.errors.join("; ");
    if (typeof o.error === "string" && o.error) return o.error;
    if (typeof o.message === "string" && o.message) return o.message;
  }
  return fallback;
}

export async function safetradeGet<T = unknown>(
  path: string,
  params: Record<string, string | number | undefined>,
  creds: SafetradeCreds,
  opts: SafetradeGetOptions = {},
): Promise<T> {
  if (!READ_SET.has(path)) {
    throw new UsageError(
      `SafeTrade-интеграция только для чтения: путь «${path}» не разрешён. ` +
        `Разрешены только: ${READ_PATHS.join(", ")}. Торговать/выводить этот код не умеет.`,
    );
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const maxAttempts = opts.maxAttempts ?? 3;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const base = safetradeBaseUrl(opts.baseUrl);
  const qs = buildQuery(params);
  const url = `${base}${path}${qs ? `?${qs}` : ""}`;

  let lastErr = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // свежий nonce на КАЖДУЮ попытку: повтор nonce = authz.invalid_nonce
    const nonce = nextNonce(now);
    const signature = signRequest(nonce, creds.apiKey, creds.apiSecret);
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "GET",
        headers: {
          "X-Auth-Apikey": creds.apiKey,
          "X-Auth-Nonce": nonce,
          "X-Auth-Signature": signature,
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
      throw new ApiError(0, `SafeTrade: сеть недоступна (${lastErr})`, EXIT.unknown);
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
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }

    if (!res.ok) {
      const msg = errorMessage(data, `HTTP ${res.status}`);
      if (res.status === 401 || res.status === 403) {
        throw new ApiError(res.status, `SafeTrade: ${msg}`, EXIT.auth);
      }
      throw new ApiError(res.status, `SafeTrade: ${msg}`, exitForStatus(res.status));
    }
    return data as T;
  }
  throw new ApiError(0, lastErr || "SafeTrade: запрос не выполнен", EXIT.internal);
}

export interface PageOptions extends SafetradeGetOptions {
  limit?: number;
  maxPages?: number;
}

export interface PagedRows {
  rows: unknown[];
  pages: number;
  truncated: boolean;
}

/**
 * Page/limit пагинация (Peatio-стиль): страницы с 1, пока батч полный.
 * Короткий батч (< limit) или пустой — конец. maxPages — предохранитель.
 */
export async function fetchAllPages(
  path: string,
  params: Record<string, string | number | undefined>,
  creds: SafetradeCreds,
  opts: PageOptions = {},
): Promise<PagedRows> {
  const limit = opts.limit ?? 100;
  const maxPages = opts.maxPages ?? 50;
  const rows: unknown[] = [];
  let pages = 0;
  for (let page = 1; page <= maxPages; page++) {
    const batch = await safetradeGet<unknown[]>(path, { ...params, page, limit }, creds, opts);
    const arr = Array.isArray(batch) ? batch : [];
    rows.push(...arr);
    pages = page;
    if (arr.length < limit) return { rows, pages, truncated: false };
  }
  return { rows, pages, truncated: true };
}

export function parseDate(s: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new UsageError(`дата должна быть ГГГГ-ММ-ДД, получено: ${s}`);
  }
  const t = Date.parse(`${s}T00:00:00Z`);
  if (!Number.isFinite(t)) throw new UsageError(`невалидная дата: ${s}`);
  return t;
}

/** --from/--to (ГГГГ-ММ-ДД) → time_from/time_to в Unix-секундах (конец дня включительно). */
export function timeRange(from?: string, to?: string): { time_from?: number; time_to?: number } {
  if ((from && !to) || (!from && to)) {
    throw new UsageError("--from и --to задаются вместе (ГГГГ-ММ-ДД) либо оба опускаются");
  }
  if (!from || !to) return {};
  const f = parseDate(from);
  const t = parseDate(to);
  if (t < f) throw new UsageError("--to раньше --from");
  return { time_from: Math.floor(f / 1000), time_to: Math.floor((t + 86_400_000 - 1) / 1000) };
}

export const TRADE_SIDES = ["buy", "sell"] as const;
export const WITHDRAW_TYPES = ["onchain", "internal"] as const;

export function assertSide(v: string): string {
  if (!(TRADE_SIDES as readonly string[]).includes(v)) {
    throw new UsageError(`--side должен быть: ${TRADE_SIDES.join(", ")}`);
  }
  return v;
}

export function assertWithdrawType(v: string): string {
  if (!(WITHDRAW_TYPES as readonly string[]).includes(v)) {
    throw new UsageError(`--type должен быть: ${WITHDRAW_TYPES.join(", ")}`);
  }
  return v;
}
