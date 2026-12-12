/**
 * Ourbit (api.ourbit.com, spot v3) — exchange integration. READ-ONLY.
 *
 * What it does: trade history (myTrades), deposits (capital/deposit/hisrec),
 * withdrawals (capital/withdraw/history), and an account probe (account).
 * What it cannot do and will not do: trade, withdraw, transfer. There is no
 * POST path in this module — the allowlist below guarantees that structurally.
 *
 * Contract: demo repo https://github.com/ourbitdevelop/ourbit-api-demo
 * (Java spot v3: SignatureInterceptor + UserDataClient). Base https://api.ourbit.com.
 *
 * Auth: every request is a GET whose query string already carries `timestamp`
 * (Unix ms). signature = hex(HMAC-SHA256(secret, queryString)) where the query
 * string INCLUDES timestamp and is signed in the exact order it is sent.
 * The signature is appended last. Key goes in the `X-OURBIT-APIKEY` header.
 * Signing only the timestamp (and then adding other params) yields 700002.
 *
 * Response shape: a bare JSON array for history endpoints (no {code,msg,data}
 * envelope). Failures are `{code, msg}` with an HTTP 400.
 *   700007 — the key has no permission for that endpoint (a key setting, not a bug).
 *   700002 — signature invalid (params added after signing, clock skew).
 *
 * No business logic here: rates, FIFO, taxes and balances are computed by the
 * accounting server. This module is a thin transport: signature, params, pages.
 */
import { createHmac } from "node:crypto";
import { ApiError, EXIT, UsageError, exitForStatus } from "../../src/errors.js";

export const OURBIT_BASE = "https://api.ourbit.com";

/**
 * Hard allowlist: only these GET paths. Anything else is refused before the network.
 *
 * Only the endpoints a plain read key can actually reach are enabled. The other
 * three are implemented and tested but commented out, because Ourbit currently
 * refuses key-scope changes for this account (code 700007 on every call), so an
 * enabled path would only produce a guaranteed failure. Re-enable by moving the
 * path back into READ_PATHS once the key gets Read / Wallet scopes.
 */
export const READ_PATHS = [
  "/api/v3/myTrades",
] as const;

/**
 * Implemented, but switched off: the key has no permission for these endpoints
 * (700007), and the scope cannot be changed on the Ourbit side right now.
 * Kept visible so the next person knows the work exists and why it is dark.
 */
export const DISABLED_PATHS = [
  // "/api/v3/account",                     // needs Read scope   -> 700007
  // "/api/v3/capital/deposit/hisrec",      // needs Wallet scope -> 700007
  // "/api/v3/capital/withdraw/history",    // needs Wallet scope -> 700007
] as const;

const READ_SET = new Set<string>(READ_PATHS);

export interface OurbitCreds {
  apiKey: string;
  apiSecret: string;
}

export interface OurbitGetOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxAttempts?: number;
  timeoutMs?: number;
  baseUrl?: string;
}

export function ourbitBaseUrl(override?: string): string {
  const raw = override || process.env.OURBIT_API_URL || OURBIT_BASE;
  return raw.replace(/\/+$/, "");
}

/** Signature: HMAC_SHA256(secret, query string including timestamp), lowercase hex. */
export function signRequest(queryString: string, apiSecret: string): string {
  return createHmac("sha256", apiSecret).update(queryString).digest("hex");
}

/** Deterministic query string: insertion order, encodeURIComponent, no empties. */
export function buildQuery(params: Record<string, string | number | undefined>): string {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
}

/**
 * Ourbit error codes to exit codes.
 * 700007 is a permission gap on the KEY (user must enable the scope in the cabinet),
 * 700002 is a signature mismatch — both are auth failures from the agent's view.
 */
export function exitForCode(code: number): number {
  if (code === 700002 || code === 700007) return EXIT.auth;
  if (code === 1003 || code === 1006 || code === 1008) return EXIT.rate;
  if (code === -1000 || code === -1100 || code === -1101) return EXIT.usage;
  return EXIT.internal;
}

interface OurbitError {
  code?: number;
  msg?: string;
}

function ourbitErrorMessage(code: number, msg: string): string {
  if (code === 700007) {
    return (
      "Ourbit: no permission for this endpoint (code 700007). " +
      "Enable the matching permission on the API key in the Ourbit cabinet " +
      "(Read / Spot trade history / Wallet deposits & withdrawals), then retry."
    );
  }
  if (code === 700002) {
    return (
      "Ourbit: signature is not valid (code 700002). " +
      "The signature must cover the whole query string including timestamp, " +
      "sent in the same order; check the server clock."
    );
  }
  return `Ourbit error ${code}: ${msg || "unknown error"}`;
}

export async function ourbitGet<T = unknown>(
  path: string,
  params: Record<string, string | number | undefined>,
  creds: OurbitCreds,
  opts: OurbitGetOptions = {},
): Promise<T> {
  if (!READ_SET.has(path)) {
    throw new UsageError(
      `Ourbit integration is read-only: path "${path}" is not allowed. ` +
        `Allowed only: ${READ_PATHS.join(", ")}. This code cannot trade or withdraw.`,
    );
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const maxAttempts = opts.maxAttempts ?? 3;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const base = ourbitBaseUrl(opts.baseUrl);

  let lastErr = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // timestamp is part of the signed string, so it is built fresh on every attempt
    const withTs: Record<string, string | number | undefined> = { ...params, timestamp: now() };
    const query = buildQuery(withTs);
    const signature = signRequest(query, creds.apiSecret);
    const url = `${base}${path}?${query}&signature=${signature}`;

    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "GET",
        headers: {
          "X-OURBIT-APIKEY": creds.apiKey,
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
      throw new ApiError(0, `Ourbit: network unavailable (${lastErr})`, EXIT.unknown);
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

    // history endpoints answer with a bare array; a failure is {code, msg}
    const err = data && !Array.isArray(data) && typeof data === "object" ? (data as OurbitError) : null;
    const code = Number(err?.code);
    if (Number.isFinite(code) && code !== 0) {
      throw new ApiError(
        res.status,
        ourbitErrorMessage(code, String(err?.msg ?? "")),
        exitForCode(code),
      );
    }

    if (!res.ok) {
      const msg =
        err && typeof err.msg === "string"
          ? err.msg
          : `HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`;
      throw new ApiError(res.status, `Ourbit: ${msg}`, exitForStatus(res.status));
    }
    return data as T;
  }
  throw new ApiError(0, lastErr || "Ourbit: request was not completed", EXIT.internal);
}

export interface PageOptions extends OurbitGetOptions {
  limit?: number;
  maxPages?: number;
}

export interface PagedRows {
  rows: unknown[];
  pages: number;
  truncated: boolean;
}

/**
 * Page pagination by `page` (1-based) while the batch is full.
 * A short batch is the end; maxPages is the fuse.
 */
export async function fetchAllPages(
  path: string,
  params: Record<string, string | number | undefined>,
  creds: OurbitCreds,
  opts: PageOptions = {},
): Promise<PagedRows> {
  const limit = opts.limit ?? 100;
  const maxPages = opts.maxPages ?? 50;
  const rows: unknown[] = [];
  let pages = 0;
  for (let page = 1; page <= maxPages; page++) {
    const batch = await ourbitGet<unknown[]>(path, { ...params, page, limit }, creds, opts);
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

/** --from/--to (YYYY-MM-DD) become startTime/endTime in Unix ms, end of day inclusive. */
export function timeRange(from?: string, to?: string): { startTime?: number; endTime?: number } {
  if ((from && !to) || (!from && to)) {
    throw new UsageError("--from and --to must be set together (YYYY-MM-DD) or both omitted");
  }
  if (!from || !to) return {};
  const f = parseDate(from);
  const t = parseDate(to);
  if (t < f) throw new UsageError("--to is earlier than --from");
  return { startTime: f, endTime: t + 86_400_000 - 1 };
}

export interface EndpointProbe {
  path: string;
  ok: boolean;
  /** true when the path is implemented but switched off (DISABLED_PATHS). */
  disabled?: boolean;
  exit?: number;
  reason?: string;
}

/**
 * Probe every allowlisted endpoint with one signed GET each.
 * Ourbit answers 700007 when the key lacks a scope, so a doctor run tells the
 * human exactly which permission is missing instead of failing on first use.
 */
export async function probeEndpoints(
  creds: OurbitCreds,
  opts: OurbitGetOptions = {},
): Promise<EndpointProbe[]> {
  const samples: Record<string, Record<string, string | number | undefined>> = {
    "/api/v3/myTrades": { symbol: "BTCUSDT" },
  };
  const out: EndpointProbe[] = [];
  for (const path of DISABLED_PATHS) {
    out.push({
      path,
      ok: false,
      disabled: true,
      reason: "disabled in code: the key has no permission (700007) and the scope cannot be changed right now",
    });
  }
  for (const path of READ_PATHS) {
    try {
      await ourbitGet(path, samples[path] ?? {}, creds, opts);
      out.push({ path, ok: true });
    } catch (e) {
      const err = e as ApiError;
      out.push({
        path,
        ok: false,
        exit: err.exit ?? EXIT.internal,
        reason: err instanceof Error ? err.message : String(e),
      });
    }
  }
  return out;
}
