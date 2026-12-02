/**
 * SafeTrade (safe.trade) — exchange integration. READ-ONLY.
 *
 * What it does: trade history (market/trades), deposits (account/deposits),
 * withdrawals (account/withdraws), key check (account/members/me).
 * What it cannot do: trade, withdraw, transfer. The code allowlists 4 GET
 * paths; POST endpoints (orders, withdraws, cancel) are absent by structure.
 *
 * Contract: public swagger https://safe.trade/api/v2/trade/public/swagger.json
 * (basePath /api/v2); operational facts live in this folder's README.md.
 * Auth: X-Auth-Apikey (kid), X-Auth-Nonce (Unix ms), X-Auth-Signature =
 * hex(HMAC-SHA256(secret, nonce + kid)). The nonce is single-use: the server
 * rejects a repeated nonce (authz.invalid_nonce), so EVERY attempt (including
 * retries) gets a fresh strictly increasing nonce.
 *
 * SafeTrade has no key-permissions endpoint (unlike Bybit query-api), so
 * read-only is not a preflight check but a structure: GET paths from the list only.
 * Ask the human for a key with minimal permissions and an IP whitelist.
 *
 * No business logic: rates, FIFO, and taxes are computed by the accounting server.
 */
import { createHmac } from "node:crypto";
import { ApiError, EXIT, UsageError, exitForStatus } from "../../src/errors.js";

export const SAFETRADE_BASE = "https://safe.trade/api/v2";

/** Hard allowlist: only these GET paths. Anything else is refused before the network. */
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

/** Signature: HMAC_SHA256(secret, nonce + kid), lowercase hex. No separator. */
export function signRequest(nonce: string, kid: string, apiSecret: string): string {
  return createHmac("sha256", apiSecret).update(nonce + kid).digest("hex");
}

export function buildQuery(params: Record<string, string | number | undefined>): string {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
}

/** Strictly increasing nonce: the server rejects a repeated nonce (replay protection). */
let lastNonce = 0;
function nextNonce(now: () => number): string {
  const n = Math.max(now(), lastNonce + 1);
  lastNonce = n;
  return String(n);
}

/** Test-only reset of the nonce counter. */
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
      `SafeTrade integration is read-only: path "${path}" is not allowed. ` +
        `Allowed only: ${READ_PATHS.join(", ")}. This code cannot trade or withdraw.`,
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
    // a fresh nonce on EVERY attempt: a repeated nonce is authz.invalid_nonce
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
      throw new ApiError(0, `SafeTrade: network unavailable (${lastErr})`, EXIT.unknown);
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
  throw new ApiError(0, lastErr || "SafeTrade: request was not completed", EXIT.internal);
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
 * Page/limit pagination (Peatio style): pages start at 1 while the batch is full.
 * A short batch (< limit) or an empty one is the end. maxPages is the fuse.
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
    throw new UsageError(`date must be YYYY-MM-DD, got: ${s}`);
  }
  const t = Date.parse(`${s}T00:00:00Z`);
  if (!Number.isFinite(t)) throw new UsageError(`invalid date: ${s}`);
  return t;
}

/** --from/--to (YYYY-MM-DD) become time_from/time_to in Unix seconds, end of day inclusive. */
export function timeRange(from?: string, to?: string): { time_from?: number; time_to?: number } {
  if ((from && !to) || (!from && to)) {
    throw new UsageError("--from and --to must be set together (YYYY-MM-DD) or both omitted");
  }
  if (!from || !to) return {};
  const f = parseDate(from);
  const t = parseDate(to);
  if (t < f) throw new UsageError("--to is earlier than --from");
  return { time_from: Math.floor(f / 1000), time_to: Math.floor((t + 86_400_000 - 1) / 1000) };
}

export const TRADE_SIDES = ["buy", "sell"] as const;
export const WITHDRAW_TYPES = ["onchain", "internal"] as const;

export function assertSide(v: string): string {
  if (!(TRADE_SIDES as readonly string[]).includes(v)) {
    throw new UsageError(`--side must be one of: ${TRADE_SIDES.join(", ")}`);
  }
  return v;
}

export function assertWithdrawType(v: string): string {
  if (!(WITHDRAW_TYPES as readonly string[]).includes(v)) {
    throw new UsageError(`--type must be one of: ${WITHDRAW_TYPES.join(", ")}`);
  }
  return v;
}
