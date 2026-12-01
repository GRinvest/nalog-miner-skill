/**
 * Коды выхода — контракт для агента.
 *
 * Агент ветвится по коду, а не по тексту ошибки:
 *   0 успех · 1 внутренняя · 2 данные/бизнес-правило · 3 ключ · 4 лимит
 *   5 исход неизвестен (есть pending → `nalog retry`) · 6 ошибка вызова
 */
export const EXIT = {
  ok: 0,
  internal: 1,
  data: 2,
  auth: 3,
  rate: 4,
  unknown: 5,
  usage: 6,
} as const;

export class UsageError extends Error {
  readonly exit: number = EXIT.usage;
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly exit: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Запрос ушёл, но ответа нет: повторять можно ТОЛЬКО с тем же Idempotency-Key. */
export class UnknownOutcomeError extends Error {
  readonly exit: number = EXIT.unknown;
  constructor(
    message: string,
    readonly idempotencyKey: string,
  ) {
    super(message);
    this.name = "UnknownOutcomeError";
  }
}

export function exitForStatus(status: number): number {
  if (status === 401 || status === 403) return EXIT.auth;
  if (status === 429) return EXIT.rate;
  if (status === 404 || status === 409 || status === 422) return EXIT.data;
  if (status >= 500) return EXIT.internal;
  return EXIT.internal;
}
