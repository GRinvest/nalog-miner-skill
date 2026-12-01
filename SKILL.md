---
name: crypto-buhgalteria
description: >-
  Учёт майнинга в «Крипто Бухгалтерия» (https://nalogminer.ru): добыча, переводы,
  обмены, продажи за рубли, показания электросчётчиков. Используй, когда человек
  говорит «добыл», «отправил на биржу», «продал», «вывел», «внеси показания».
  Читает историю сделок, вводов и выводов Bybit (только read-only ключ).
api_version: "1.1.0"
repository: https://github.com/GRinvest/nalog-miner-skill
---

# Крипто Бухгалтерия — навык агента

Работай через CLI `nalog` из этого репозитория. **Не пиши свой HTTP-клиент и не
ходи curl'ом**: идемпотентность, повторы после сбоя и коды ошибок уже сделаны.
Своя обёртка = риск записать сделку дважды.

## 1. Установка (один раз)

```bash
npm i -g github:GRinvest/nalog-miner-skill    # Node >= 20, сборка выполняется сама
nalog version                                # {"package":"1.1.0","api":"1.1.0"}
```

Без глобальной установки:

```bash
git clone git@github.com:GRinvest/nalog-miner-skill.git && cd nalog-miner-skill
npm install                                  # соберёт dist/
node dist/cli.js doctor                      # дальше все команды так же
```

## 2. Ключ и проверка готовности

Ключ создаёт **человек**: кабинет → Настройки → API. Вид `cb_live_…`.
Никогда не выдумывай ключ. Если ключа нет — попроси человека создать и передать.

```bash
printf '%s' "$KEY" | nalog key set     # кладёт в ~/.config/nalog/api.key, права 600
nalog doctor                           # ключ, версия API, подписка, закрытые периоды
```

`doctor` сверяет версию контракта навыка с сервером. Если он говорит «обнови
навык» — обнови репозиторий и повтори; не работай на устаревшем контракте.

Ключ живёт вне репозитория. Не кладй его в файлы проекта, в аргументы команд
(видны в `ps` и истории) и в логи. Альтернатива файлу — `NALOG_API_KEY`.

## 3. Как читать результат

- `stdout` — JSON: успех это ответ сервера, `--dry-run` это то, что было бы отправлено.
- `stderr` — `{"error":{"message":"…","status":422,"exit":2}}`.
- Ветвись **по коду выхода**, а не по тексту:

| Код | Значение | Что делать |
|---|---|---|
| 0 | успех | продолжить |
| 2 | данные / бизнес-правило (422, 404, 409) | прочитать `message` — это текст правила на русском; исправить данные или спросить человека |
| 3 | ключ (401, 403) | ключ неверен, отозван или только для чтения — попросить человека |
| 4 | лимит (429) | подождать; CLI уже уважает `Retry-After` |
| 5 | **исход неизвестен** (сеть/5xx) | только `nalog retry` — НЕ повторять `add` |
| 6 | ошибка вызова | исправить команду/тело, в сеть ничего не ушло |

Код 5 — особый: запрос мог дойти до сервера. `nalog retry` повторяет его с тем же
`Idempotency-Key`, поэтому дубль сделки не создастся. Новый `add` создаст новую запись.

## 4. Правила предметной области

Проверено живыми вызовами API, не по документации:

1. **Суммы и количества — строки**: `"32.5"`, не `32.5`. Деньги — рубли. CLI отклонит число до отправки.
2. **Даты** — `ГГГГ-ММ-ДД`.
3. **Кошелёк обязателен всегда**, включая биржу, и должен относиться к выбранному сервису и активу. Иначе `422 Кошелёк должен относиться к выбранным сервису и активу`. Смотри `nalog list services` и `nalog list wallets`.
4. **`txid` обязателен** для `mining` и `transfer`, а также для `swap`, если отдаёшь с кошелька. У добычи это txid выплаты — он попадает в отчёт ФНС. Без него `422 Укажите txid выплаты`.
5. **Добыча**: нужны оба курса — `rateUsdt` (цена монеты в USDT на дату) и `rateCbr` (курс ЦБ USD/RUB). Курс ЦБ бери **только у сервера**: `nalog cbr-rate ГГГГ-ММ-ДД`. Не ходи на cbr.ru и не выдумывай курс.
6. **Продажа за рубли** (`type: "fiat"`): обязателен `rubReceived` — сколько рублей **фактически** пришло на карту, и `toBankId` из `nalog list banks`. Курсы не нужны, себестоимость посчитает сервер.
7. **Перед списанием** — `nalog balances`. Списать больше остатка нельзя: `422 Нельзя списать больше, чем есть на балансе. Доступно …`.
8. **Закрытый период менять нельзя**: `nalog periods` → `boundary` (`год*100+месяц`). Записи этого периода и раньше сервер отклонит. Открывает период только человек в кабинете.
9. **Удаление — только по явной просьбе человека.** CLI требует `--yes`. Правка и удаление пересчитывают балансы и налоги автоматически.
10. **Отчёты ФНС/НДФЛ и настройки** человек делает сам в кабинете — агент туда не лезет.

## 5. Сценарии

### «Добыл 32 PEARL на биржу»

```bash
nalog list assets      # найти монету: ticker + network → assetId
nalog list pools       # пул → fromPoolId
nalog list services    # биржа/кошелёк → toServiceId
nalog list wallets     # кошелёк этого сервиса и актива → toWalletId
nalog cbr-rate 2026-12-01
nalog add journal --json '{
  "opDate":"2026-12-01","type":"mining",
  "assetId":1,"fromPoolId":1,"toServiceId":1,"toWalletId":1,
  "quantity":"32","rateUsdt":"1.92","rateCbr":"82.3692",
  "txid":"<txid выплаты>"
}'
```

`rateUsdt` — цена монеты в USDT на дату добычи: спроси человека или возьми из его слов.
Нет монеты/пула/кошелька в справочнике — создай: `nalog add assets --json '{"ticker":"PEARL","fullName":"Pearl","network":"Mainnet"}'`.

### «Отправил на другой кошелёк»

```bash
nalog balances
nalog add journal --json '{
  "opDate":"2026-12-01","type":"transfer","assetId":1,"quantity":"10",
  "fromServiceId":1,"fromWalletId":1,"toServiceId":2,"toWalletId":2,
  "txid":"<txid перевода>"
}'
```

### «Продал за рубли»

```bash
nalog balances
nalog list banks
nalog add journal --json '{
  "opDate":"2026-12-01","type":"fiat","assetId":1,"quantity":"10",
  "fromServiceId":1,"fromWalletId":1,"toBankId":1,"rubReceived":"5521.00"
}'
```

### «Обменял PEARL на USDT»

```bash
nalog add journal --json '{
  "opDate":"2026-12-01","type":"swap","assetId":1,"quantity":"10",
  "toAssetId":2,"toQuantity":"19.2",
  "fromServiceId":1,"fromWalletId":1,"toServiceId":1,"toWalletId":2,
  "txid":"<txid, если отдаёшь с кошелька>"
}'
```

Курс обмена сервер посчитает из количеств.

### «Внеси показания счётчика»

```bash
nalog list meters
nalog add power --json '{
  "meterId":1,"year":2026,"month":11,"readDate":"2026-11-30",
  "meterStart":"1000","meterEnd":"1500","miningKwh":"480"
}'
```

## 6. Команды

```bash
nalog doctor | me | balances | periods
nalog cbr-rate 2026-12-01
nalog list journal --query type=mining --query year=2026 --limit 50
nalog list assets|pools|services|wallets|banks|meters|power
nalog get journal 42
nalog add journal --json '{…}'          # или --file draft.json, или JSON в stdin
nalog update journal 42 --json '{…}'
nalog delete journal 42 --yes
nalog archive 3 | nalog restore 3       # счётчик
nalog pending | nalog retry             # незавершённый запрос и его безопасный повтор
nalog call GET /journal --query limit=5 # любой путь контракта, если команды не хватает
nalog add journal --json '{…}' --dry-run
nalog version | help
```

Флаги: `--json` `--file` `--query k=v` `--limit` `--offset` `--idem KEY` `--dry-run` `--base-url URL` `--yes`.

`Idempotency-Key` генерируется сам на каждую запись. Явный `--idem` нужен, только
если ты сознательно повторяешь тот же запрос.

## 7. Когда что-то не сходится

1. `nalog doctor` — ключ, версия контракта, подписка, граница периодов.
2. `nalog pending` — есть ли незавершённая запись; если да, `nalog retry`.
3. Код 2 — прочитай текст правила и исправь данные; не подгоняй числа наугад.
4. Полный контракт: `api/openapi.json` (снимок с прода) и `GET /openapi.json`.

Лимит API: 120 запросов в минуту на ключ.

## 8. Bybit — история сделок, вводов, выводов (ТОЛЬКО ЧТЕНИЕ)

> **Ключ проси у человека ТОЛЬКО read-only.** Без прав торговли, вывода и
> переводов. Никогда не проси write-ключ и не предлагай его создать. Эта
> интеграция не умеет торговать/выводить — в коде нет ни одного POST-пути,
> только 4 GET-эндпоинта. Если ключ не read-only — CLI откажет (код 3).

Как человек создаёт ключ: Bybit → API Management → Create New Key →
**Read-Only** (system-generated, HMAC), права не выбирать, IP-whitelist по
желанию. Передаёт агенту `apiKey` + `apiSecret`.

```bash
echo '{"apiKey":"…","apiSecret":"…"}' | nalog bybit key set   # ~/.config/nalog/bybit.json, 600
nalog bybit doctor          # проверяет: readOnly=1 и нет прав записи; иначе код 3
```

Ключ живёт вне репозитория (`~/.config/nalog/bybit.json`, 600) либо
`BYBIT_API_KEY` + `BYBIT_API_SECRET`. Не класть в репо, аргументы команд, логи.

### Команды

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
  `rows` — сырые записи Bybit, без пересчёта. Курсы/налоги считает сервер бухгалтерии.

### Как переносить факты в бухгалтерию

Bybit-история — это **доказательства**, а не готовые записи. Агент берёт из неё
факт и записывает через `nalog add journal` (раздел 5), соблюдая все правила
раздела 4 (суммы строками, кошелёк обязателен, txid, закрытые периоды).

- **Сделки** (`trades`, execution/list): `side` Buy/Sell, `execPrice`, `execQty`,
  `execFee`, `feeCurrency`, `execTime` (ms), `symbol`, `orderId`, `execId`.
  Крипто→крипто обмен на споте → `type:"swap"`, `txid` = `execId`/`orderId`.
  Продажа за рубли на Bybit идёт через P2P — этот read-only API его не отдаёт;
  `rubReceived` спроси у человека (сколько фактически пришло на карту).
- **Вводы** (`deposits`, deposit/query-record): `coin`, `chain`, `amount`, `txID`,
  `status`, `successAt`, `toAddress` → `type:"transfer"` НА биржу, `txid` = `txID`.
  Записывай как завершённый факт только `status:3` (success) или `10012`.
  `1`/`2` — в процессе, `4` — failed, `7xxxx` — rollback: не записывать как приход.
- **Выводы** (`withdrawals`, withdraw/query-record): `coin`, `chain`, `amount`,
  `withdrawFee`, `txID`, `status` (строка), `toAddress`, `createTime`, `withdrawId`,
  `withdrawType` → `type:"transfer"` С биржи, `txid` = `txID`. Завершённый факт —
  `status:"success"`; при failed/cancelled `txID` пуст — не записывать.

Дата операции из ms-полей (`execTime`/`successAt`/`createTime`) → ГГГГ-ММ-ДД.
Перед записью — `nalog balances` и `nalog periods` (закрытый период не трогаем).

### Ошибки и гео

- Код 3 — ключ не read-only / неверный / отозван. Попроси человека пересоздать
  именно Read-Only ключ.
- Код 4 — лимит Bybit; CLI сам уважает `Retry-After`.
- HTTP 403 от Bybit — IP в запрещённой локации (US/материковый Китай) либо ключ
  без доступа. Нужен выход в поддерживаемой стране.
- `retCode != 0` — текст `retMsg` отдаётся как есть, читай и исправляй.
