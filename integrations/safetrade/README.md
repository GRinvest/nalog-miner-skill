# SafeTrade — интеграция (ТОЛЬКО ЧТЕНИЕ)

Часть пакета `nalog-miner-skill`. Бухгалтерия — корневой [`SKILL.md`](../../SKILL.md);
этот файл — только про SafeTrade (safe.trade).

> **Ключ проси у человека с минимальными правами и IP-whitelist.** Интеграция
> не умеет торговать/выводить — в коде белый список из 4 GET-путей, ни одного
> POST. В отличие от Bybit, у SafeTrade **нет эндпоинта прав ключа**, поэтому
> read-only гарантируется структурой кода, а не префлайтом. `doctor` проверяет
> только то, что ключ рабочий (`members/me`).

## Что умеет

- История сделок (`/trade/market/trades`), вводов (`/trade/account/deposits`),
  выводов (`/trade/account/withdraws`), проверка ключа (`/trade/account/members/me`).
- Page/limit пагинация, `--from`/`--to` → Unix-секунды.
- `rows` — сырые записи SafeTrade. Курсы, FIFO, налоги считает сервер бухгалтерии.

Контракт: публичный swagger `https://safe.trade/api/v2/trade/public/swagger.json`
(basePath `/api/v2`). Снимок в репо не хранится: это рабочий файл разработки,
код и тесты его не читают, а устаревшая копия вводила бы в заблуждение.
Операционные факты зафиксированы в этом README; полный swagger — по URL
(браузер/прокси: прямой запрос с датацентровых IP режется Cloudflare).

## Ключ и подпись

Ключ создаёт человек: safe.trade → настройки API. **Нужен включённый 2FA**,
секрет показывается один раз. **Обязательно добавь доверенные IP при создании
ключа** — без них API SafeTrade не работает (правило владельца, проверено
живьём). В whitelist должен попасть фактический IP выхода агента: если трафик
идёт через туннель/прокси — IP выхода туннеля, а не локальный адрес. Узнать
выход: `curl https://api.ipify.org`. При смене выхода обновляй whitelist,
иначе `authz.apikey_untrusted_ip` (код 3). Проси минимальные права.

```bash
echo '{"apiKey":"***","apiSecret":"…"}' | nalog safetrade key set   # keys.json, секция safetrade, 600
nalog safetrade doctor        # проверка ключа через members/me
```

Ключ живёт в едином файле всех сервисов `~/.config/nalog/keys.json` (600),
секция `safetrade`. Альтернатива — `SAFETRADE_API_KEY` + `SAFETRADE_API_SECRET`.
Не класть в репо, аргументы команд, логи.

Подпись (делает CLI, руками не надо): заголовки `X-Auth-Apikey` (kid),
`X-Auth-Nonce` (Unix ms), `X-Auth-Signature` = `hex(HMAC-SHA256(secret, nonce + kid))`,
без разделителя. **Nonce одноразовый**: повтор того же nonce сервер отклоняет
(`authz.invalid_nonce`), поэтому каждая попытка (включая ретраи) получает свежий
строго возрастающий nonce. Окно — ±5 секунд от времени сервера: держи часы
синхронизированными (NTP), иначе `authz.nonce_expired`.

## Команды

```bash
nalog safetrade trades --market btcusdt --side sell --from 2026-11-01 --to 2026-11-30
nalog safetrade deposits --coin usdt --from 2026-11-01 --to 2026-11-30
nalog safetrade withdrawals --type onchain --from 2026-11-01 --to 2026-11-30
```

- `--from`/`--to` (ГГГГ-ММ-ДД) задаются вместе либо оба опускаются; конец дня
  включительно. Лимита длины диапазона в swagger нет — объём ограничивает
  пагинация.
- `trades`: `--market` (например `btcusdt`), `--side` (`buy`/`sell`).
- `deposits`: `--coin`, `--status` (submitted, canceled, rejected, accepted,
  processing, skipped, collecting, collected, fee_collecting, fee_processing,
  fee_collected, errored).
- `withdrawals`: `--coin`, `--type` (`onchain`/`internal`), `--status` (prepared,
  canceled, accepted, skipped, to_reject, rejected, processing, under_review,
  succeed, failed, errored, confirming).
- `--limit` (1–100, по умолчанию 100), `--max-pages N` (предохранитель,
  по умолчанию 50). `truncated:true` — есть ещё страницы: сузь диапазон.
- Вывод: `{source:"safetrade", kind, count, pages, truncated, rows}`.

## Как переносить факты в бухгалтерию

SafeTrade-история — **доказательства**, а не готовые записи. Агент берёт факт
и записывает через `nalog add journal` (корневой SKILL.md, раздел 5), соблюдая
правила раздела 4. **Суммы в ответах SafeTrade — числа**; в бухгалтерию передавай
строками (`"32.5"`). Даты `created_at`/`completed_at` (ISO) → ГГГГ-ММ-ДД.

- **Сделки** (`trades`): `market` (btcusdt), `side` (buy/sell), `price`, `amount`,
  `total`, `fee`, `fee_currency`, `created_at`, `id`, `order_id`.
  Крипто→крипто обмен на бирже → `type:"swap"`. По правилам бухгалтерии swap
  с биржи не требует txid (оба кошелька null); для ссылки на факт используй
  `id`/`order_id` в комментарии к операции, если нужно. Продажа за рубли —
  спроси у человека `rubReceived` (сколько фактически пришло на карту).
- **Вводы** (`deposits`): `currency`, `amount`, `txid`, `credited` (boolean),
  `completed_at`, `status`, `from_address`, `address` → `type:"transfer"` НА
  биржу, `txid` = `txid`. **Завершённый факт — только `credited:true`**
  (и `completed_at` заполнен); статусы collecting/processing — ещё не приход.
- **Выводы** (`withdrawals`): `currency_id`, `amount`, `fee`, `txid` (если пуст —
  `tid`), `rid` (адрес получателя), `status`, `type` (onchain/internal),
  `created_at`, `completed_at` → `type:"transfer"` С биржи, `txid` = `txid`/`tid`.
  **Завершённый факт — `status:"succeed"`**; failed/canceled/errored — не записывать.

Перед записью — `nalog balances` и `nalog periods` (закрытый период не трогаем).

## Ошибки и гео

- Код 3 — ключ неверен/отозван/IP не в whitelist. Текст `authz.*` отдаётся как есть:
  `invalid_nonce` (повтор nonce), `nonce_expired` (часы), `invalid_signature`,
  `apikey_not_active`, `apikey_untrusted_ip`.
- Код 2 — 422, невалидные параметры; код 4 — 429, CLI уважает `Retry-After`.
- **Cloudflare**: публичный swagger-путь режется Cloudflare (403 с датацентровых
  IP). Приватные API-эндпоинты с ключом и whitelisted IP выхода отработали
  (проверено живьём 2026-12-02; трафик хоста идёт через туннель). Если 403
  появится на API — нужен разрешённый выход; IP выхода — в whitelist ключа.

## Код и тесты

`safetrade.ts` — транспорт: подпись, белый список, свежий nonce на попытку,
page/limit пагинация, окна дат. `safetrade.test.mjs` — тесты. Бизнес-логики нет.
