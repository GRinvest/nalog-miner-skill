/**
 * Transport. No business logic: rates, FIFO, taxes, and balances are computed by the server.
 *
 * What bare curl does not have:
 *  - Idempotency-Key is generated for every write;
 *  - when the outcome is unknown (network/5xx) the request is stored as pending,
 *    and `nalog retry` repeats it with the SAME key — no duplicate row;
 *  - 429 honors Retry-After;
 *  - an error becomes an exit code, not text the agent has to guess.
 */
import { randomUUID } from "node:crypto";
import { ApiError, EXIT, UnknownOutcomeError, exitForStatus } from "./errors.js";
import { appendHistory, clearPending, writePending } from "./config.js";
export function buildUrl(base, path, query) {
    const entries = Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== "");
    const qs = entries
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join("&");
    return `${base}${path}${qs ? `?${qs}` : ""}`;
}
function errorEnvelope(data) {
    if (data && typeof data === "object" && "error" in data) {
        const e = data.error;
        if (e) {
            return {
                message: typeof e.message === "string" ? e.message : null,
                code: typeof e.code === "string" ? e.code : null,
            };
        }
    }
    return { message: null, code: null };
}
function messageOf(data) {
    return errorEnvelope(data).message;
}
export function createClient(opts) {
    const fetchImpl = opts.fetchImpl ?? fetch;
    const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    const maxAttempts = opts.maxAttempts ?? 3;
    const timeoutMs = opts.timeoutMs ?? 30_000;
    async function call(method, path, o = {}) {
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
            let res;
            try {
                const headers = {
                    authorization: `Bearer ${opts.key}`,
                    accept: "application/json",
                };
                if (o.body !== undefined)
                    headers["content-type"] = "application/json";
                if (idem)
                    headers["idempotency-key"] = idem;
                res = await fetchImpl(url, {
                    method,
                    headers,
                    body: o.body === undefined ? undefined : JSON.stringify(o.body),
                    signal: AbortSignal.timeout(timeoutMs),
                });
            }
            catch (e) {
                lastNetworkError = e instanceof Error ? e.message : String(e);
                if (attempt < maxAttempts) {
                    await sleep(500 * attempt);
                    continue;
                }
                if (isWrite && idem) {
                    throw new UnknownOutcomeError(`network did not respond (${lastNetworkError}). Outcome unknown — retry: nalog retry`, idem);
                }
                throw new ApiError(0, `network unavailable: ${lastNetworkError}`, EXIT.unknown);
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
            let data = null;
            try {
                data = text ? JSON.parse(text) : null;
            }
            catch {
                data = { raw: text };
            }
            if (isWrite)
                clearPending();
            appendHistory({
                at: new Date().toISOString(),
                method,
                path,
                status: res.status,
                idempotencyKey: idem ?? null,
            });
            if (res.status >= 500) {
                if (isWrite && idem) {
                    throw new UnknownOutcomeError(`server responded ${res.status}. Outcome unknown — retry: nalog retry`, idem);
                }
                throw new ApiError(res.status, messageOf(data) ?? `server ${res.status}`, EXIT.internal, errorEnvelope(data).code);
            }
            if (!res.ok) {
                const env = errorEnvelope(data);
                throw new ApiError(res.status, env.message ?? `HTTP ${res.status}`, exitForStatus(res.status), env.code);
            }
            return data;
        }
        throw new ApiError(0, lastNetworkError || "request was not completed", EXIT.internal);
    }
    /** Binary download (attachment): GET without JSON parsing, returns bytes. */
    async function download(path) {
        const url = buildUrl(opts.baseUrl, path);
        let res;
        try {
            res = await fetchImpl(url, {
                method: "GET",
                headers: { authorization: `Bearer ${opts.key}`, accept: "*/*" },
                signal: AbortSignal.timeout(timeoutMs),
            });
        }
        catch (e) {
            throw new ApiError(0, `network unavailable: ${e instanceof Error ? e.message : String(e)}`, EXIT.unknown);
        }
        if (!res.ok) {
            const text = await res.text();
            let data = null;
            try {
                data = text ? JSON.parse(text) : null;
            }
            catch {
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
        get: (path, o) => call("GET", path, o),
        post: (path, o) => call("POST", path, o),
        put: (path, o) => call("PUT", path, o),
        del: (path, o) => call("DELETE", path, o),
        download,
    };
}
