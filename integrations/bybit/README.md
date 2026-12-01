# Bybit — интеграция (ТОЛЬКО ЧТЕНИЕ)

Часть пакета `nalog-miner-skill`. Бухгалтерия — корневой [`SKILL.md`](../../SKILL.md);
этот файл — только про Bybit.

> **Ключ проси у человека ТОЛЬКО read-only.** Без прав торговли, вывода и
> переводов. Никогда не проси write-ключ и не предлагай его создать. Эта
> интеграция не умеет торговать/выводить — в коде белый список из 4 GET-путей,
> ни одного POST. Если ключ не read-only — CLI откажет (код 3).

## Что умеет

- История сделок (`execution/list`), вводов (`deposit/query-record`),
  выводов (`withdraw/query-record`), проверка ключа (`user/query-api`).
- Cursor-пагинация, автонарезка диапазона под лимиты API.
- `rows` — сырые записи Bybit без пересчёта: курсы, FIFO, налоги считает
  сервер бухгалтерии.

## Ключ

Как человек создаёт ключ: Bybit → API Management → Create New Key →
**Read-Only** (system-generated, HMAC), права не выбирать, IP-whitelist по
желанию. Передаёт агенту `apiKey` + `apiSecret`.

```bash
echo '{"apiKey":"…","apiSecret":"…"}' | nalog bybit key set   # keys.json, секция bybit, 600
nalog bybit doctor          # проверяет: readOnly=1 и нет прав записи; иначе код 3
```

Ключ живёт в едином файле всех сервисов `~/.config/nalog/keys.json` (600),
секция `bybit`. Альтернатива — `BYBIT_API_KEY` + `BYBIT_API_SECRET`.
Не класть в репо, аргументы команд, логи.

## Команды

```bash
nalog bybit trades --category spot --from 2026-11-01 --to 2026-11-30 [--symbol BTCUSDT] [--base-coin BTC]
nalog bybit deposits --coin USDT --from 2026-11-01 --to 2026-11-30
nalog bybit withdrawals --withdraw-type 2 --from 2026-11-01 --to 2026-11-30
```

- `--from`/`--to` (ГГГГ-ММ-ДД) задаются вместе либо оба опускаются. Диапазон
  сам режется на окна под лимиты API: сделки ≤7 дней, вводы/выводы <30 дней.
- `--category`: `spot` (по умолчанию), `linear`, `inverse`, `option`.
- `--withdraw-type`: `0` on-chain, `1` off-chain (внутренние), `2` все (по умолчанию).
- `--max-pages N` — предохранитель пагинации (по умолчанию 50). `truncated:true`
  в ответе значит «есть ещё страницы» — сузь диапазон или подними лимит.
- Вывод: `{source:"bybit", kind, count, pages, truncated, windows, rows}`.

## Как переносить факты в бухгалтерию

Bybit-история — это **доказательства**, а не готовые записи. Агент берёт из неё
факт и записывает через `nalog add journal` (корневой SKILL.md, раздел 5),
соблюдая все правила раздела 4 (суммы строками, кошелёк обязателен, txid,
закрытые периоды).

- **Сделки** (`trades`): `side` Buy/Sell, `execPrice`, `execQty`, `execFee`,
  `feeCurrency`, `execTime` (ms), `symbol`, `orderId`, `execId`.
  Крипто→крипто обмен на споте → `type:"swap"`, `txid` = `execId`/`orderId`.
  Продажа за рубли на Bybit идёт через P2P — этот read-only API его не отдаёт;
  `rubReceived` спроси у человека (сколько фактически пришло на карту).
- **Вводы** (`deposits`): `coin`, `chain`, `amount`, `txID`, `status`,
  `successAt`, `toAddress` → `type:"transfer"` НА биржу, `txid` = `txID`.
  Записывай как завершённый факт только `status:3` (success) или `10012`.
  `1`/`2` — в процессе, `4` — failed, `7xxxx` — rollback: не записывать как приход.
- **Выводы** (`withdrawals`): `coin`, `chain`, `amount`, `withdrawFee`, `txID`,
  `status` (строка), `toAddress`, `createTime`, `withdrawId`, `withdrawType`
  → `type:"transfer"` С биржи, `txid` = `txID`. Завершённый факт —
  `status:"success"`; при failed/cancelled `txID` пуст — не записывать.

Дата операции из ms-полей (`execTime`/`successAt`/`createTime`) → ГГГГ-ММ-ДД.
Перед записью — `nalog balances` и `nalog periods` (закрытый период не трогаем).

## Ошибки и гео

- Код 3 — ключ не read-only / неверный / отозван. Попроси человека пересоздать
  именно Read-Only ключ.
- Код 4 — лимит Bybit; CLI сам уважает `Retry-After`.
- HTTP 403 от Bybit — IP в запрещённой локации (US/материковый Китай) либо ключ
  без доступа. Нужен выход в поддерживаемой стране.
- `retCode != 0` — текст `retMsg` отдаётся как есть, читай и исправляй.

## Код и тесты

`bybit.ts` — транспорт: HMAC-подпись GET, белый список путей, пагинация,
окна дат, read-only-гейт. `bybit.test.mjs` — тесты. Бизнес-логики нет.
