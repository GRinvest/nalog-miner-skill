# Changelog

## 1.6.0 — вложения: чек к выводу в фиат, фото табло к показанию

Контракт API 1.2.0 (снимок обновлён с прода, 25 путей). Вложения — только у
показаний счётчика и продажи за рубли: доказательство для налоговой и электриков.

- `nalog attach --journal ID --file чек.pdf` / `--meter ID --year Y --month M --file табло.png`:
  mime по расширению, лимит 10 МБ на клиенте, dataUrl строится сам, Idempotency-Key сам.
- `nalog attachments --journal ID | --meter ID --year Y --month M` — список.
- `nalog attachment-file --id N --out путь` — бинарное скачивание (новый `client.download`).
- `nalog attachment-delete --id N --yes`.
- SKILL.md: сценарий «Прикрепи чек/фото», api_version 1.2.0.
- 14 новых тестов (транспорт + валидация CLI). Контракт совпадает с продом.

## 1.5.1 — Ankr key set принимает эндпоинт-URL

Дашборд Ankr выдаёт эндпоинт-URL с зашитым ключом (`rpc.ankr.com/multichain/<key>`),
а не голый ключ. `nalog ankr key set` теперь принимает: JSON `{apiKey}`, JSON
`{endpoint}`, голый URL или ключ в stdin. Ключ извлекается из последнего сегмента
пути; тот же ключ работает на per-chain путях `rpc.ankr.com/<chain>/<key>`
(проверено живьём: bsc chainId 56, баланс и переводы читаются). +2 теста.

## 1.5.0 — интеграция Ankr RPC: блокчейн-слой (только чтение)

Добавлено:

- `integrations/ankr/` — третья интеграция: баланс адреса (нативный и токен),
  входящие/исходящие переводы токена по событию Transfer (`eth_getLogs`),
  chainId/последний блок. Фокус: BSC, USDT BEP20 — что пришло на кошелёк
  после вывода с биржи.
- **Ankr требует API-ключ** (публичный доступ закрыт, `-32000 Unauthorized`);
  бесплатный ключ: https://www.ankr.com/rpc/. Эндпоинт `rpc.ankr.com/<chain>/<key>`.
- Read-only структурно: белый список 5 JSON-RPC методов (`eth_chainId`,
  `eth_blockNumber`, `eth_getBalance`, `eth_call`, `eth_getLogs`); методов
  отправки транзакций нет; приватный ключ кошелька не хранится — Ankr key ≠
  ключ кошелька, двигать средства код не может.
- TORPC-негоциация (`Accept-Token-Tier` / `Token-Tier`); дефолт tier 0 — сырые
  логи гарантируют `transactionHash`/`blockNumber` для txid; Transfer
  декодируется своими силами (topics/data), нормализация понимает и
  декодированную форму `args`. Tier 2 — экспериментально через `--tier`.
- Суммы: base units → `valueDecimal` с учётом decimals токена (USDT BSC = 18).
- `nalog ankr key set | doctor | balance | transfers`; секция `ankr` в едином
  `keys.json` либо `ANKR_API_KEY`.
- Диапазоны блоков: дефолт последние 10000, нарезка по 5000, `--max-chunks` 20,
  `truncated`.
- 22 новых юнит-теста (моки). Контракт API бухгалтерии не менялся: 1.1.0.

## 1.4.1 — убран рабочий swagger-снимок SafeTrade

`integrations/safetrade/swagger.json` удалён: его не читает ни код, ни тесты,
ни гейты — это рабочий файл разработки, а не часть дистрибутива. Операционные
факты контракта — в README интеграции; полный swagger доступен по URL.
`api/openapi.json` остаётся: его читает код в рантайме (валидация тел, типы,
гейт дрейфа) — это функциональная зависимость пакета.
Уточнено гео-поведение SafeTrade по живой проверке: Cloudflare режет публичный
swagger-путь, приватные API-эндпоинты с ключом работают напрямую.

## 1.4.0 — интеграция SafeTrade (только чтение)

Добавлено:

- `integrations/safetrade/` — вторая биржевая интеграция по тем же правилам:
  README.md, код, тесты, снимок контракта `swagger.json` (30 путей).
- Транспорт SafeTrade (Peatio-стиль): `X-Auth-Apikey` / `X-Auth-Nonce` /
  `X-Auth-Signature` = hex(HMAC-SHA256(secret, nonce + kid)). Nonce одноразовый
  (replay protection) — каждая попытка, включая ретраи, получает свежий строго
  возрастающий nonce; окно ±5 секунд от времени сервера.
- Белый список из 4 GET-путей: `members/me`, `market/trades`, `account/deposits`,
  `account/withdraws`. POST-эндпоинтов (orders, withdraws, cancel) в коде нет.
- У SafeTrade нет эндпоинта прав ключа (аналога Bybit query-api) — read-only
  гарантируется структурой (только GET из списка); `doctor` проверяет ключ через
  `members/me`. Ключ просим с минимальными правами и IP-whitelist (нужен 2FA).
- `nalog safetrade key set | doctor | trades | deposits | withdrawals`.
- Page/limit пагинация (короткий батч = конец), `--max-pages` 50, `truncated`.
- `--from`/`--to` → `time_from`/`time_to` в Unix-секундах (конец дня включительно).
- Ключи — секция `safetrade` в едином `keys.json`; env `SAFETRADE_API_KEY` +
  `SAFETRADE_API_SECRET`.
- 18 новых юнит-тестов. Контракт API бухгалтерии не менялся: 1.1.0.

## 1.3.0 — структура: интеграции отдельно, ключи в одном файле

Причина: корневой навык описывает только бухгалтерию; сервисов будут сотни —
каждый живёт в своей папке со своим README, а навык даёт ссылки. Ключи всех
сервисов — в одном файле, а не по файлу на сервис.

Изменено:

- `integrations/<сервис>/` — папка на интеграцию: README.md (инструкция),
  код, тесты. Bybit перенесён из `src/integrations/` в `integrations/bybit/`.
- Корневой `SKILL.md`: раздел 8 — только ссылки на интеграции; контент Bybit
  переехал в `integrations/bybit/README.md`.
- `integrations/README.md` — каталог, правила добавления, единое хранение ключей.
- **Единый файл ключей** `~/.config/nalog/keys.json` (600), секция на сервис
  (`nalog`, `bybit`, …). Легаси `api.key`/`bybit.json` читаются как fallback
  и поглощаются в keys.json при записи.
- `nalog keys` — какие сервисы настроены (без значений ключей).
- Сборка: `dist/src/` + `dist/integrations/`, bin `dist/src/cli.js`.
- Контракт API бухгалтерии не менялся: 1.1.0.

## 1.2.0 — первая биржевая интеграция: Bybit (только чтение)

Добавлено:

- `src/integrations/bybit.ts` — транспорт Bybit V5: HMAC-подпись GET, белый список
  из 4 GET-путей (`user/query-api`, `execution/list`, `asset/deposit/query-record`,
  `asset/withdraw/query-record`). Торговых/выводных эндпоинтов в коде нет —
  интеграция структурно не умеет торговать.
- `nalog bybit key set | doctor | trades | deposits | withdrawals`.
- **Ключ строго read-only**: `doctor` и каждая команда данных проверяют ключ через
  `query-api` (`readOnly=1` и пустые `permissions`); иначе отказ, код 3.
- Ключ вне репозитория: `~/.config/nalog/bybit.json` (600) либо
  `BYBIT_API_KEY` + `BYBIT_API_SECRET`. `.gitignore` закрывает `bybit.json`.
- Cursor-пагинация (`--max-pages`, предохранитель 50 страниц, `truncated` в ответе).
- Автонарезка диапазона под лимиты API: сделки ≤7 дней, вводы/выводы <30 дней.
- `--category` (spot/linear/inverse/option), `--coin`, `--symbol`, `--base-coin`,
  `--withdraw-type` (0/1/2, по умолчанию 2 = все), `--from`/`--to`.
- `rows` — сырые записи Bybit без пересчёта; бизнес-логику считает сервер бухгалтерии.
- SKILL.md раздел 8: read-only-предупреждение, создание ключа, команды, перенос
  фактов в журнал (сделки→swap, вводы/выводы→transfer, статусы завершения).
- 21 новый юнит-тест (подпись, белый список, retCode→код, read-only-гейт,
  пагинация, окна дат, хранение ключа, CLI). Всего 53 теста.

Контракт API бухгалтерии не менялся: `1.1.0` (см. `api/CHANGELOG.md`).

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
