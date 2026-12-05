/**
 * Exit codes — the contract for the agent.
 *
 * The agent branches on the code, not on the error text:
 *   0 success · 1 internal · 2 data/business rule · 3 key · 4 rate limit
 *   5 outcome unknown (pending exists → `nalog retry`) · 6 usage error
 */
export const EXIT = {
    ok: 0,
    internal: 1,
    data: 2,
    auth: 3,
    rate: 4,
    unknown: 5,
    usage: 6,
};
export class UsageError extends Error {
    exit = EXIT.usage;
    constructor(message) {
        super(message);
        this.name = "UsageError";
    }
}
export class ApiError extends Error {
    status;
    exit;
    code;
    constructor(status, message, exit, 
    /** Стабильный машинный код от сервера (ERR_ASSET_UNKNOWN и т.п.). */
    code = null) {
        super(message);
        this.status = status;
        this.exit = exit;
        this.code = code;
        this.name = "ApiError";
    }
}
/** The request was sent but no response came back: retry ONLY with the same Idempotency-Key. */
export class UnknownOutcomeError extends Error {
    idempotencyKey;
    exit = EXIT.unknown;
    constructor(message, idempotencyKey) {
        super(message);
        this.idempotencyKey = idempotencyKey;
        this.name = "UnknownOutcomeError";
    }
}
export function exitForStatus(status) {
    if (status === 401 || status === 403)
        return EXIT.auth;
    if (status === 429)
        return EXIT.rate;
    // 400 — запрос собран неверно (кривой query-параметр и т.п.): это ошибка
    // вызова, а не бизнес-правило, и в документированном наборе это exit 6.
    if (status === 400)
        return EXIT.usage;
    if (status === 404 || status === 409 || status === 422)
        return EXIT.data;
    if (status >= 500)
        return EXIT.internal;
    return EXIT.internal;
}
