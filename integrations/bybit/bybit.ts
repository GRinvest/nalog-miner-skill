/**
 * Bybit — first exchange integration. READ-ONLY.
 *
 * What it does: trade history (execution/list), deposits (deposit/query-record),
 * withdrawals (withdraw/query-record), and a key check (user/query-api).
 * What it cannot do and will not do: trade, withdraw, transfer. There is no
 * POST path in the code — the allowlist below guarantees that structurally.
 *
 * Ask the human for a READ-ONLY key only (no trade/withdraw/transfer permissions).
 * Every data command checks the key via query-api first and refuses if the key
 * is not read-only or has any write permission.
 *
 * No business logic here: rates, FIFO, taxes, and balances are computed by the
 * accounting server. This module is a thin transport: signature, pages, date windows.
 */
import { createHmac } from "node:crypto";
import { ApiError, EXIT, UsageError, exitForStatus } from "../../src/errors.js";

export const BYBIT_BASE = "https://api.bybit.com";
export const RECV_WINDOW = "5000";
const DAY_MS = 86_400_000;

/** Hard allowlist: only these GET paths. Anything else is refused. */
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

/** GET signature: HMAC_SHA256(timestamp + apiKey + recvWindow + queryString), lowercase hex. */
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

/** Bybit retCode to an exit code. retMsg is passed through as-is. */
export function exitForRetCode(retCode: number): number {
  // bad key / signature / permissions / IP / expired key
  if ([10003, 10004, 10005, 10007, 10010, 10024, 33004].includes(retCode)) return EXIT.auth;
  // rate limits
  if ([10006, 10018].includes(retCode)) return EXIT.rate;
  // bad request parameters
  if (retCode === 10001) return EXIT.data;
  // everything else (including 10002 timestamp expired, 10016 service error) is internal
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
      `Bybit integration is read-only: path "${path}" is not allowed. ` +
        `Allowed only: ${READ_PATHS.join(", ")}. This code cannot trade or withdraw.`,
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
      throw new ApiError(0, `Bybit: network unavailable (${lastErr})`, EXIT.unknown);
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
        "Bybit returned 403: the IP is in a blocked location (US or mainland China), or the key has no access. " +
          "Need an egress in a supported country and a valid read-only key.",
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
        `Bybit retCode ${retCode}: ${data?.retMsg ?? "unknown error"}`,
        exitForRetCode(Number(retCode)),
      );
    }
    return data?.result as T;
  }
  throw new ApiError(0, lastErr || "Bybit: request was not completed", EXIT.internal);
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
 * The key must be read-only (readOnly=1) and have NO write permissions.
 * A Bybit Read-Only key does not let you pick permissions — every permissions array is empty.
 * If any permission exists (trade/withdraw/transfer), refuse.
 */
export function assertReadOnly(info: KeyInfoResult): void {
  if (info.readOnly !== 1) {
    throw new ApiError(
      403,
      "The Bybit key is NOT read-only (readOnly=0). The integration works only with keys that have no write permissions. " +
        "Create a Read-Only key in Bybit, API Management, and pass it.",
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
      `The Bybit key is marked read-only but has permissions: ${granted.join("; ")}. ` +
        "Need a key with NO trade, withdraw, or transfer permissions. Create a clean Read-Only key.",
      EXIT.auth,
    );
  }
}

/** Key check before any data command. One query-api call per command. */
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

/** Cursor pagination: pull pages until nextPageCursor is empty or maxPages is hit. */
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
    throw new UsageError(`date must be YYYY-MM-DD, got: ${s}`);
  }
  const t = Date.parse(`${s}T00:00:00Z`);
  if (!Number.isFinite(t)) throw new UsageError(`invalid date: ${s}`);
  return t;
}

export interface Window {
  startTime: number;
  endTime: number;
}

/**
 * Split a range into windows no longer than maxSpanMs.
 * Trades: endTime-startTime <= 7 days. Deposits/withdrawals: < 30 days (use 29 as margin).
 * This is transport chunking for API limits, not business logic.
 */
export function chunkWindows(from: number, to: number, maxSpanMs: number): Window[] {
  if (to < from) throw new UsageError("--to is earlier than --from");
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
    throw new UsageError(`--category must be one of: ${TRADE_CATEGORIES.join(", ")}`);
  }
  return c as TradeCategory;
}

export function assertWithdrawType(v: string): number {
  if (!["0", "1", "2"].includes(v)) {
    throw new UsageError("--withdraw-type: 0 (on-chain), 1 (off-chain), 2 (all)");
  }
  return Number(v);
}
