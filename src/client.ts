/**
 * Транспорт. Бизнес-логики здесь нет: курсы, FIFO, налоги и остатки считает сервер.
 *
 * Главное, чего нет у голого curl:
 *  - Idempotency-Key генерируется сам на каждую запись;
 *  - при неизвестном исходе (сеть/5xx) запрос сохраняется в pending,
 *    и `nalog retry` повторяет его с ТЕМ ЖЕ ключом — дубль сделки не создаётся;
 *  - 429 уважает Retry-After;
 *  - ошибка превращается в код выхода, а не в текст, который надо угадывать.
 */
import { randomUUID } from "node:crypto";
import { ApiError, EXIT, UnknownOutcomeError, exitForStatus } from "./errors.js";
import { appendHistory, clearPending, writePending } from "./config.js";

export type Method = "GET" | "POST" | "PUT" | "DELETE";

export interface CallOptions {
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  idempotencyKey?: string;
  dryRun?: boolean;
}

export interface ClientOptions {
  key: string;
  baseUrl: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  maxAttempts?: number;
}

export function buildUrl(
  base: string,
  path: string,
  query?: Record<string, string | number | undefined>,
): string {
  const entries = Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== "");
  const qs = entries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
  return `${base}${path}${qs ? `?${qs}` : ""}`;
}

function messageOf(data: unknown): string | null {
  if (data && typeof data === "object" && "error" in data) {
    const e = (data as { error?: { message?: unknown } }).error;
    if (e && typeof e.message === "string") return e.message;
  }
  return null;
}

export function createClient(opts: ClientOptions) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxAttempts = opts.maxAttempts ?? 3;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  async function call(method: Method, path: string, o: CallOptions = {}): Promise<unknown> {
    const url = buildUrl(opts.baseUrl, path, o.query);
    const isWrite = method !== "GET";
    const idem = isWrite ? (o.idempotencyKey ?? randomUUID()) : undefined;

    if (o.dryRun) {
      return { dryRun: true, method, url, body: o.body ?? null, idempotencyKey: idem ?? null };
    }

    if (isWrite && idem) {
      writePending({
        idempotencyKey: idem,
        method,
        path,
        body: o.body ?? null,
        at: new Date().toISOString(),
      });
    }

    let lastNetworkError = "";
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let res: Response;
      try {
        const headers: Record<string, string> = {
          authorization: `Bearer ${opts.key}`,
          accept: "application/json",
        };
        if (o.body !== undefined) headers["content-type"] = "application/json";
        if (idem) headers["idempotency-key"] = idem;
        res = await fetchImpl(url, {
          method,
          headers,
          body: o.body === undefined ? undefined : JSON.stringify(o.body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        lastNetworkError = e instanceof Error ? e.message : String(e);
        if (attempt < maxAttempts) {
          await sleep(500 * attempt);
          continue;
        }
        if (isWrite && idem) {
          throw new UnknownOutcomeError(
            `сеть не ответила (${lastNetworkError}). Исход записи неизвестен — повтори: nalog retry`,
            idem,
          );
        }
        throw new ApiError(0, `сеть недоступна: ${lastNetworkError}`, EXIT.unknown);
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

      if (isWrite) clearPending();
      appendHistory({
        at: new Date().toISOString(),
        method,
        path,
        status: res.status,
        idempotencyKey: idem ?? null,
      });

      if (res.status >= 500) {
        if (isWrite && idem) {
          throw new UnknownOutcomeError(
            `сервер ответил ${res.status}. Исход записи неизвестен — повтори: nalog retry`,
            idem,
          );
        }
        throw new ApiError(res.status, messageOf(data) ?? `сервер ${res.status}`, EXIT.internal);
      }
      if (!res.ok) {
        throw new ApiError(res.status, messageOf(data) ?? `HTTP ${res.status}`, exitForStatus(res.status));
      }
      return data;
    }
    throw new ApiError(0, lastNetworkError || "запрос не выполнен", EXIT.internal);
  }

  /** Бинарное скачивание (вложение): GET без JSON-разбора, возвращает байты. */
  async function download(path: string): Promise<{ bytes: Uint8Array; contentType: string }> {
    const url = buildUrl(opts.baseUrl, path);
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "GET",
        headers: { authorization: `Bearer ${opts.key}`, accept: "*/*" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new ApiError(0, `сеть недоступна: ${e instanceof Error ? e.message : String(e)}`, EXIT.unknown);
    }
    if (!res.ok) {
      const text = await res.text();
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      throw new ApiError(res.status, messageOf(data) ?? `HTTP ${res.status}`, exitForStatus(res.status));
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    appendHistory({ at: new Date().toISOString(), method: "GET", path, status: res.status, idempotencyKey: null });
    return { bytes, contentType: res.headers.get("content-type") ?? "application/octet-stream" };
  }

  return {
    call,
    get: (path: string, o?: CallOptions) => call("GET", path, o),
    post: (path: string, o?: CallOptions) => call("POST", path, o),
    put: (path: string, o?: CallOptions) => call("PUT", path, o),
    del: (path: string, o?: CallOptions) => call("DELETE", path, o),
    download,
  };
}
