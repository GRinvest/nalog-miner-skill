---
name: crypto-buhgalteria
description: >-
  Учёт майнинга в «Крипто Бухгалтерия» (https://nalogminer.ru): записывать добычу, переводы, обмены и продажи за рубли через REST API. Используй, когда пользователь говорит «добыл», «отправил на биржу», «продал», «внеси показания счётчика».
api_version: "1.1.0"
repository: https://github.com/GRinvest/nalog-miner-skill
---

# Крипто Бухгалтерия — API для агента

Источник контракта и скриптов: https://github.com/GRinvest/nalog-miner-skill

База: `https://nalogminer.ru/api/v1`
Авторизация — заголовок на каждый запрос:

```
Authorization: Bearer <ВАШ_КЛЮЧ>
```

Ключ выдаёт человек в настройках кабинета (вкладка «API»). Ключ начинается с `cb_live_`.
Если ключа нет — попроси человека создать его и передать тебе. Никогда не выдумывай ключ.

Проверка совместимости: `GET /openapi.json` → `info.version`. Если он новее `api_version`
из шапки этого файла — попроси человека обновить skill из репозитория.

## Что ты умеешь

Повседневные записи: добыча с пула, переводы между кошельками/биржами, обмены,
продажи за рубли, показания электросчётчиков. Справочники: монеты, пулы, сервисы,
кошельки. Отчёты (ФНС, НДФЛ) и настройки человек делает сам в кабинете — не пытайся.

## Главные правила

1. Все суммы и количества — СТРОКИ: `"33.83"`, не числа. Деньги — рубли.
2. Даты — `ГГГГ-ММ-ДД`.
3. Перед записью продажи/перевода проверь остаток: `GET /balances`. Списать больше,
   чем есть, нельзя — сервер отклонит, и это правильно.
4. У добычи обязательны оба курса: `rateUsdt` (цена монеты в USDT) и `rateCbr`
   (курс ЦБ USD/RUB на дату). Курс ЦБ бери у сервера: `GET /cbr-rate?date=...` —
   не ходи на cbr.ru сам и не выдумывай курс.
5. У продажи за рубли (`type: "fiat"`) обязательно поле `rubReceived` — сколько
   рублей ФАКТИЧЕСКИ пришло на карту. Спроси у человека, если он не сказал.
6. На каждую запись (POST/PUT/DELETE) ставь заголовок `Idempotency-Key`
   с уникальным значением (например UUID). При сетевом сбое повтори запрос с ТЕМ ЖЕ
   значением — дубль сделки не создастся. Новое значение = новая сделка.
7. Ошибка `422` — бизнес-правило: прочитай `error.message`, исправь данные или
   спроси человека. `401` — ключ неверен/отозван. `429` — подожди `Retry-After` секунд.
8. Никогда не удаляй записи без явной просьбы человека. Правка и удаление
   пересчитывают балансы и налоги автоматически.
9. Закрытый период (сданный отчёт) менять нельзя: записи этого периода и раньше
   сервер отклонит с `422`. Проверь `GET /periods` — `boundary` (год*100+месяц)
   показывает границу заморозки. Открывает период только человек в кабинете.

## Сценарий: «добыл 32 PEARL на биржу»

1. `GET /assets` — найди монету (ticker+network). Нет — создай `POST /assets`.
2. `GET /services` и `GET /wallets` — найди место поступления.
3. `GET /cbr-rate?date=2026-11-29` — курс ЦБ на дату добычи.
4. `POST /journal`:

```json
{
  "opDate": "2026-11-29",
  "type": "mining",
  "assetId": 1,
  "toServiceId": 1,
  "toWalletId": 2,
  "quantity": "32",
  "rateUsdt": "1.92",
  "rateCbr": "82.2732",
  "fromPoolId": 1
}
```

`rateUsdt` — цена монеты в USDT на дату (спроси человека или возьми из его слов).
`toWalletId` можно не указывать, если у сервиса нет кошельков.

## Сценарий: «отправил на другой кошелёк»

`POST /journal` c `type: "transfer"`, `assetId`, `quantity`,
`fromServiceId`/`fromWalletId` → `toServiceId`/`toWalletId`.
Сначала `GET /balances` — убедись, что количество есть на месте отправления.

## Сценарий: «продал за рубли»

`POST /journal` c `type: "fiat"`, `assetId`, `quantity`,
`fromServiceId`/`fromWalletId`, `toBankId` (`GET /banks`),
`rubReceived: "5521.00"`. Курс не нужен — сервер посчитает сам.

## Сценарий: «обменял PEARL на USDT»

`POST /journal` c `type: "swap"`, `assetId` (отдаваемая), `quantity`,
`toAssetId` (получаемая), `toQuantity`, `fromServiceId`, `toServiceId`.
Курс обмена сервер посчитает из количеств.

## Сценарий: показания счётчика

`GET /meters` — список приборов. `POST /power`:

```json
{ "meterId": 1, "year": 2026, "month": 11, "readDate": "2026-11-30",
  "meterStart": "1000", "meterEnd": "1500", "miningKwh": "480" }
```

## Эндпоинты

- `GET /journal?type=&year=&month=&assetId=&limit=&offset=` — список сделок
- `POST /journal`, `GET/PUT/DELETE /journal/{id}` — сделки
- `GET/POST /assets`, `PUT/DELETE /assets/{id}` — монеты {ticker, network}
- `GET/POST /pools`, `PUT/DELETE /pools/{id}` — пулы {name, url}
- `GET/POST /services`, `PUT/DELETE /services/{id}` — сервисы {name, kind: exchange|wallet}
- `GET/POST /wallets`, `PUT/DELETE /wallets/{id}` — кошельки {serviceId, assetId, address}
- `GET /banks` — банки (только чтение; реквизиты заводит человек)
- `GET/POST /meters`, `PUT/DELETE /meters/{id}`, `POST /meters/{id}/archive|restore`
- `GET /power?year=&meterId=`, `POST /power` — показания
- `GET /balances` — остатки по местам
- `GET /periods` — закрытые периоды и граница заморозки
- `GET /cbr-rate?date=ГГГГ-ММ-ДД` — официальный курс ЦБ (кэшируется на сервере)
- `GET /me` — почта и подписка
- `GET /openapi.json` — полная спецификация (без ключа)

Ответы: успех — JSON объекта или `{items: [...]}`; ошибка — `{error: {message}}`
с человеческим текстом на русском. Лимит 120 запросов/мин на ключ.
