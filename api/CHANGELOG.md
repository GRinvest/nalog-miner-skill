# CHANGELOG — контракт API для агента

Версия здесь совпадает с `info.version` в `api/openapi.json`.

## 1.0.0 — 2026-11-29

Первый публичный контракт.

- Журнал: `mining`, `transfer`, `fiat`, `swap`, CRUD + фильтры.
- Справочники: assets, pools, services, wallets; `banks` только чтение.
- Счётчики: `meters` (архив/восстановление), `power`.
- Помощники: `balances`, `periods`, `cbr-rate`, `me`, `openapi.json`.
- Аутентификация: Bearer-ключ `cb_live_…`, скоупы `read`/`write`, sha256 в базе.
- Идемпотентность: `Idempotency-Key` на запись, claim-before-execute.
- Бизнес-правила возвращаются `422` с человеческим текстом.
- Лимиты: 120 запросов/мин на ключ, тело до 64 КБ.
