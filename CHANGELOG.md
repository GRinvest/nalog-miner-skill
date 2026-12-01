# Changelog

## 1.1.0 — навык стал дистрибутивом

Пакет `nalog-miner-skill` с CLI `nalog` вместо прототипов `scripts/*.mjs`.
Причина: прототипы не были пакетом (нет `package.json`), не имели типов, кодов
выхода и `--dry-run`, а `journal-entry.mjs` не генерировал `Idempotency-Key` сам —
защита от дубля сделки была переложена на агента.

Добавлено:

- `nalog` — единый CLI: `doctor`, `me`, `balances`, `periods`, `cbr-rate`,
  `list`, `get`, `add`, `update`, `delete`, `archive`, `restore`, `pending`,
  `retry`, `call`, `key set`, `version`, `help`.
- Идемпотентность: ключ генерируется сам на каждую запись; при неизвестном исходе
  (сеть/5xx) запрос сохраняется в `pending`, и `nalog retry` повторяет его с тем же
  ключом — дубль не создаётся.
- Коды выхода: `0` успех · `2` данные/правило · `3` ключ · `4` лимит ·
  `5` исход неизвестен · `6` ошибка вызова.
- `--dry-run`, `--idem`, `--query`, `--limit`, `--offset`, `--base-url`, `--yes`.
- Валидация тела по `api/openapi.json` **до отправки**: обязательные поля, типы
  (суммы строками), перечисления, лишние ключи.
- `doctor`: ключ и его права, версия контракта против сервера, подписка,
  граница закрытых периодов.
- Ключ вне репозитория: `~/.config/nalog/api.key` (600) через `nalog key set`,
  либо `NALOG_API_KEY`. `.gitignore` закрывает `*.key`, `keys/`, `.env*`.
- `scripts/check-contract.mjs` — гейт дрейфа снимка против живого API.
- Типы из контракта (`openapi-typescript`), 32 юнит-теста.
- `install/{openclaw,claude-code,universal}.md` ставят **CLI и навык**, а не один файл.

Исправлено в правилах навыка (проверено живыми вызовами, старая дока врала):

- `toWalletId` **обязателен всегда**, включая биржу, и должен относиться к
  выбранному сервису и активу. Раньше было написано «можно не указывать».
- `txid` обязателен для `mining` и `transfer`, а также для `swap` с кошелька.

Удалено: `scripts/lib/client.mjs`, `scripts/cbr-rate.mjs`, `scripts/journal-entry.mjs`.

Контракт API: `1.1.0` (см. `api/CHANGELOG.md`).
