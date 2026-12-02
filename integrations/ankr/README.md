# Ankr RPC — блокчейн-интеграция (ТОЛЬКО ЧТЕНИЕ)

Часть пакета `nalog-miner-skill`. Бухгалтерия — корневой [`SKILL.md`](../../SKILL.md);
этот файл — только про Ankr RPC (https://www.ankr.com/rpc/).

> Интеграция **не может двигать средства**: белый список read-only JSON-RPC
> методов, методов отправки транзакций в коде нет. Приватный ключ кошелька
> интеграция НЕ хранит и ничего не подписывает. **Ankr API-key ≠ ключ кошелька.**

## Что умеет

- Баланс адреса: нативный (BNB/ETH) и токен (по умолчанию USDT BEP20 в BSC).
- Входящие/исходящие переводы токена по событию `Transfer` (`eth_getLogs`):
  что пришло на адрес, сколько, в какой транзакции.
- `chainId`, последний блок — для проверки ключа и цепочки.

Зачем: после вывода с биржи (Bybit → USDT BEP20) отследить, что фактически
пришло на кошелёк, и записать факт в бухгалтерию с txid транзакции.

## Ключ (обязателен)

Публичный доступ Ankr закрыт: без ключа любой вызов → `-32000 Unauthorized`.
**Бесплатный ключ**: https://www.ankr.com/rpc/ (создать аккаунт → API key).
Эндпоинт: `https://rpc.ankr.com/<chain>/<key>`, chain по умолчанию `bsc`.

```bash
# Дашборд Ankr выдаёт эндпоинт-URL с зашитым ключом — key set принимает его как есть:
echo '{"endpoint":"https://rpc.ankr.com/multichain/<key>"}' | nalog ankr key set
# либо голый ключ/URL: echo '{"apiKey":"…"}' | nalog ankr key set
nalog ankr doctor                            # chainId (bsc=56) + последний блок
```

Ключ из URL автоматически извлекается (последний сегмент пути). Тот же ключ
работает на per-chain путях `rpc.ankr.com/<chain>/<key>` — проверено живьём;
интеграция использует именно их (bsc по умолчанию).

Ключ живёт в едином файле всех сервисов `~/.config/nalog/keys.json` (600),
секция `ankr`. Альтернатива — `ANKR_API_KEY`. Не класть в репо/аргументы/логи.

## Команды

```bash
nalog ankr balance --address 0x…                          # USDT BEP20 (дефолтный токен)
nalog ankr balance --address 0x… --native                 # BNB
nalog ankr balance --address 0x… --token 0x… [--chain bsc]
nalog ankr transfers --address 0x…                        # входящие USDT, последние 10000 блоков
nalog ankr transfers --address 0x… --direction out|all [--token 0x…]
nalog ankr transfers --address 0x… --from-block N --to-block N [--max-chunks N]
```

- `transfers`: `--direction in` (дефолт) — что пришло НА адрес; `out` — что
  ушло; `all` — оба. Диапазон: `--blocks N` (дефолт 10000, от последнего блока)
  либо точный `--from-block/--to-block`. Нарезка по 5000 блоков на запрос,
  предохранитель `--max-chunks` (дефолт 20), `truncated:true` — диапазон не
  дочитан, сузь его.
- Дефолтный токен — канонический **USDT (BEP20) в BSC**:
  `0x55d398326f99059fF775485246999027B3197955`. **Decimals = 18** (не 6, как
  в Ethereum/Tron). `balance` читает `symbol()`/`decimals()` у контракта —
  самопроверка: если адрес токена неверный, symbol покажет другой.
- Вывод: `{chain, address, token:{contract,symbol,decimals}, direction, count,
  chunks, truncated, rows}`; строка перевода: `{from, to, value (base units),
  valueDecimal, contract, txHash, blockNumber, logIndex}`.

## TORPC (token-efficient JSON-RPC)

Ankr поддерживает слой сжатия ответов (https://www.ankr.com/docs/agentic-rpc/torpc/):
заголовок `Accept-Token-Tier: 0|1|2`, ответ `Token-Tier: <применённый>`.
Tier не гарантирован (бюджет сжатия) — читай фактический заголовок ответа.

**Дефолт интеграции — tier 0** (сырой стандартный JSON-RPC): у `eth_getLogs`
гарантированно есть `transactionHash`/`blockNumber` — они нужны для txid в
бухгалтерии; событие Transfer декодируем сами (topics/data). Tier 2
«схлопывает» логи и может терять поля — `--tier 2` только после живой проверки
формы ответа. Нормализация понимает обе формы (сырую и декодированную `args`).

Суммы в ответе — сырые base units; `valueDecimal` применяет decimals токена
(чистая арифметика единиц, не бизнес-логика). Курсы/налоги считает сервер
бухгалтерии.

## Как переносить факты в бухгалтерию

Входящий перевод USDT на твой адрес = завершённый вывод с биржи. Записывай
через `nalog add journal` (корневой SKILL.md, раздел 5): `type:"transfer"`
С биржи НА кошелёк, `quantity` = `valueDecimal` (строкой), `txid` = `txHash`.
Дата операции: бери `completed_at` вывода из биржевой интеграции
(Bybit/SafeTrade) — строки переводов несут `blockNumber`, но не timestamp;
при необходимости дату блока можно получить обозревателем. Перед записью —
`nalog balances` и `nalog periods` (закрытый период не трогаем).

## Ошибки

- `-32000 Unauthorized / API key` → код 3: ключ неверен/не задан.
- HTTP 429 → код 4, CLI уважает `Retry-After`.
- `-32602` невалидные параметры → код 2; `-32601` метод не поддерживается → код 6.
- Гео-блокировки не наблюдалось: зондирование достигало эндпоинта (ошибка была
  auth, не geo-403). Трафик хоста идёт через туннель — выход стабильный.

## Код и тесты

`ankr.ts` — транспорт: белый список методов, TORPC-негоциация, декодирование
Transfer/hex/decimals, нарезка блоков. `ankr.test.mjs` — тесты (моки, без сети).
Бизнес-логики нет.
