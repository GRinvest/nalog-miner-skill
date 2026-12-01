/**
 * Тонкая обёртка над API «Крипто Бухгалтерия».
 *
 * Здесь НЕТ бизнес-логики: ни курсов, ни FIFO, ни налогов. Всё это считает
 * сервер, иначе появится вторая реализация и она разойдётся с первой.
 * Задача обёртки: Bearer, JSON, Idempotency-Key, разбор 422/401/429.
 */
export const BASE_URL = process.env.API_BASE_URL ?? "https://nalogminer.ru/api/v1";

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function createClient({ apiKey = process.env.API_KEY, baseUrl = BASE_URL } = {}) {
  if (!apiKey) throw new Error("API_KEY не задан");

  async function request(method, path, { body, idempotencyKey } = {}) {
    const headers = { authorization: `Bearer ${apiKey}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;

    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });

      if (res.status === 429 && attempt < 2) {
        const wait = Number(res.headers.get("retry-after") ?? "2");
        await new Promise((r) => setTimeout(r, Math.max(1, wait) * 1000));
        continue;
      }

      const text = await res.text();
      const data = text ? JSON.parse(text) : null;
      if (!res.ok) {
        throw new ApiError(res.status, data?.error?.message ?? `HTTP ${res.status}`);
      }
      return data;
    }
    throw new ApiError(429, "слишком много запросов, повторите позже");
  }

  return {
    get: (path) => request("GET", path),
    post: (path, body) => request("POST", path, { body, idempotencyKey: crypto.randomUUID() }),
    put: (path, body) => request("PUT", path, { body, idempotencyKey: crypto.randomUUID() }),
    del: (path) => request("DELETE", path, { idempotencyKey: crypto.randomUUID() }),
  };
}
