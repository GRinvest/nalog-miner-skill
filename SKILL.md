---
name: crypto-buhgalteria
description: >-
  Учёт майнинга в «Крипто Бухгалтерия» (https://nalogminer.ru): добыча, переводы,
  обмены, продажи за рубли, показания электросчётчиков. Используй, когда человек
  говорит «добыл», «отправил на биржу», «продал», «вывел», «внеси показания».
  Интеграции бирж и сервисов — отдельные README в integrations/ (раздел 8).
api_version: "1.2.0"
repository: https://github.com/GRinvest/nalog-miner-skill
---

# Крипто Бухгалтерия — навык агента

Работай через CLI `nalog` из этого репозитория. **Не пиши свой HTTP-клиент и не
ходи curl'ом**: идемпотентность, повторы после сбоя и коды ошибок уже сделаны.
Своя обёртка = риск записать сделку дважды.

## 1. Установка (один раз)

```bash
npm i -g github:GRinvest/nalog-miner-skill    # Node >= 20, сборка выполняется сама
nalog version                                # {"package":"1.3.0","api":"1.1.0"}
```

Без глобальной установки:

```bash
git clone git@github.com:GRinvest/nalog-miner-skill.git && cd nalog-miner-skill
npm install                                  # соберёт dist/
node dist/src/cli.js doctor                      # дальше все команды так же
```

## 2. Ключ и проверка готовности

Ключ создаёт **человек**: кабинет → Настройки → API. Вид `cb_live_…`.
Никогда не выдумывай ключ. Если ключа нет — попроси человека создать и передать.

```bash
printf '%s' "$KEY" | nalog key set     # кладёт в ~/.config/nalog/keys.json (секция nalog), права 600
nalog doctor                           # ключ, версия API, подписка, закрытые периоды
```

`doctor` сверяет версию контракта навыка с сервером. Если он говорит «обнови
навык» — обнови репозиторий и повтори; не работай на устаревшем контракте.

Ключ живёт вне репозитория. Не кладй его в файлы проекта, в аргументы команд
(видны в `ps` и истории) и в логи. Альтернатива файлу — `NALOG_API_KEY`.

**Все ключи всех сервисов — в одном файле** `~/.config/nalog/keys.json` (600),
секция на сервис (`nalog`, `bybit`, …). `nalog keys` показывает, какие сервисы
настроены, без значений ключей.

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

### «Прикрепи чек к выводу в рубли» / «Фото табло к показанию»

Вложения — доказательство связи с реальным миром: чек (PDF/скан/фото) у вывода
в фиат и фото табло у показания счётчика. У остальных сделок вложений нет.

```bash
# файл из чата сохрани во временный файл, затем:
nalog attach --journal 42 --file /tmp/chek.pdf
nalog attach --meter 3 --year 2026 --month 12 --file /tmp/tablo.png
nalog attachments --journal 42
nalog attachment-file --id 7 --out /tmp/chek.pdf
```

Лимиты: 5 файлов на запись, 10 МБ каждый; PDF, PNG, JPEG, WEBP, GIF, MP4, WEBM.
Сервер проверяет содержимое по magic bytes. Закрытый период вложения не принимает
(код 2). Удаление — `nalog attachment-delete --id 7 --yes`, только по просьбе человека.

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
nalog attach --journal 42 --file чек.pdf   # вложение к выводу в фиат
nalog attach --meter 3 --year 2026 --month 12 --file табло.png
nalog attachments --journal 42             # список вложений
nalog attachment-file --id 7 --out чек.pdf # скачать
nalog attachment-delete --id 7 --yes
nalog pending | nalog retry             # незавершённый запрос и его безопасный повтор
nalog call GET /journal --query limit=5 # любой путь контракта, если команды не хватает
nalog add journal --json '{…}' --dry-run
nalog keys | version | help
```

Флаги: `--json` `--file` `--query k=v` `--limit` `--offset` `--idem KEY` `--dry-run` `--base-url URL` `--yes`.
Вложения: `--journal ID` `--meter ID` `--year Y` `--month M` `--out PATH` `--name NAME`.

`Idempotency-Key` генерируется сам на каждую запись. Явный `--idem` нужен, только
если ты сознательно повторяешь тот же запрос.

## 7. Когда что-то не сходится

1. `nalog doctor` — ключ, версия контракта, подписка, граница периодов.
2. `nalog pending` — есть ли незавершённая запись; если да, `nalog retry`.
3. Код 2 — прочитай текст правила и исправь данные; не подгоняй числа наугад.
4. Полный контракт: `api/openapi.json` (снимок с прода) и `GET /openapi.json`.

Лимит API: 120 запросов в минуту на ключ.

## 8. Интеграции сервисов (биржи, пулы, блокчейны)

Этот навык описывает ТОЛЬКО бухгалтерию. Интеграции — отдельные сервисы, каждый
в своей папке `integrations/<сервис>/` со своим README. Не дописывай интеграции
в этот файл и не изобретай свой клиент для сервиса — читай его README.

Каталог и правила добавления: [`integrations/README.md`](integrations/README.md).

| Сервис | Что умеет | README |
|---|---|---|
| Bybit | только чтение: история сделок, вводов, выводов; ключ строго read-only | [`integrations/bybit/README.md`](integrations/bybit/README.md) |
| SafeTrade | только чтение: история сделок, вводов, выводов; ключ с минимальными правами | [`integrations/safetrade/README.md`](integrations/safetrade/README.md) |
| Ankr RPC | блокчейн, только чтение: баланс и переводы токена по адресу (BSC, USDT BEP20); нужен API-ключ Ankr | [`integrations/ankr/README.md`](integrations/ankr/README.md) |

Когда человек говорит «возьми историю с Bybit» (или другого сервиса) — открой
README интеграции и работай по нему. Команды интеграций встроены в тот же CLI
(`nalog bybit …`). Ключи всех сервисов — в одном файле `~/.config/nalog/keys.json`
(секция на сервис, права 600, вне репозитория); `nalog keys` показывает, какие
сервисы настроены, без значений ключей.
