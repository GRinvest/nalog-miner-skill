# nalog-miner-skill

Агентский навык и CLI для «Крипто Бухгалтерия» (https://nalogminer.ru) — учёт майнинга:
добыча и вывод в рубли, показания электросчётчиков.

Сценарий: человек даёт агенту ссылку на этот репозиторий и ключ из кабинета.
Агент ставит пакет, читает `SKILL.md` и работает готовыми командами — не изобретая
свой HTTP-клиент.

## Быстрый старт

```bash
git clone --depth 1 https://github.com/GRinvest/nalog-miner-skill.git /opt/nalog-miner-skill
chmod +x /opt/nalog-miner-skill/dist/src/cli.js
ln -sf /opt/nalog-miner-skill/dist/src/cli.js /usr/local/bin/nalog
printf '%s' "$KEY" | nalog key set           # ключ в ~/.config/nalog/keys.json (секция nalog, 600)
nalog doctor                                 # ключ, версия API, подписка, периоды
```

Ключ создаёт человек: кабинет → Настройки → API, вид `cb_live_…`.
В репозитории ключей нет и быть не может.

Дальше — команды:

```bash
nalog balances
nalog cbr-rate 2026-12-01
nalog list journal --query type=mining --limit 20
nalog add journal --json '{"opDate":"2026-12-01","type":"mining","assetId":1,…}'
nalog retry            # безопасный повтор после сетевого сбоя
```

Полная инструкция для агента — [`SKILL.md`](SKILL.md).

## Почему не curl

- `Idempotency-Key` генерируется сам на каждую запись; при неизвестном исходе
  (сеть/5xx) запрос сохраняется, и `nalog retry` повторяет его **с тем же ключом** —
  дубль сделки не создаётся.
- `429` уважает `Retry-After`.
- Ошибки превращаются в **коды выхода**, а не в текст, который надо угадывать:
  `0` успех · `2` данные/правило · `3` ключ · `4` лимит · `5` исход неизвестен · `6` ошибка вызова.
- Тело проверяется по контракту **до отправки**: суммы строками, обязательные поля,
  перечисления, лишние ключи.

## Интеграции сервисов

Каждая интеграция — отдельная папка `integrations/<сервис>/` со своим README
(инструкция), кодом и тестами. Корневой `SKILL.md` описывает только бухгалтерию
и ссылается на интеграции — сервисов будут сотни, в один навык их не писать.

- **Bybit** (готово, только чтение: сделки, вводы, выводы; ключ строго read-only) —
  [`integrations/bybit/README.md`](integrations/bybit/README.md).
- **SafeTrade** (готово, только чтение: сделки, вводы, выводы; белый список GET,
  ключ с минимальными правами) — [`integrations/safetrade/README.md`](integrations/safetrade/README.md).
- **Ankr RPC** (готово, блокчейн, только чтение: баланс адреса и переводы токена;
  BSC / USDT BEP20; нужен API-ключ Ankr) — [`integrations/ankr/README.md`](integrations/ankr/README.md).
- Каталог и правила добавления — [`integrations/README.md`](integrations/README.md).

Ключи всех сервисов — в одном файле `~/.config/nalog/keys.json` (600), секция на
сервис. `nalog keys` показывает настроенные сервисы без значений ключей.

## Устройство

```
SKILL.md                  навык для агента: правила, сценарии, команды
src/                      ядро бухгалтерии: config, contract, client, cli, errors
integrations/             интеграции: папка на сервис (README + код + тесты)
integrations/bybit/       Bybit: только чтение, белый список GET-путей
integrations/safetrade/   SafeTrade: только чтение, HMAC nonce+kid
integrations/ankr/        Ankr RPC: блокчейн только чтение, BSC/USDT BEP20, TORPC
dist/                     собранный CLI, лежит в репозитории
api/openapi.json          снимок контракта с прода — не правится руками
api/CHANGELOG.md          что менялось в контракте API
scripts/check-contract.mjs  гейт дрейфа: снимок против живого API
test/                     юнит-тесты ядра (тесты Bybit — в integrations/bybit/)
install/                  подключение в конкретный харнесс
```

Бизнес-логики здесь нет: курсы, FIFO, налоги и остатки считает сервер. CLI — только
транспорт и проверка формы запроса.

## Контракт и дрейф

```bash
npm run check:contract          # снимок против прода; код 1 = сервер ушёл вперёд
npm run check:contract -- --write   # обновить снимок, затем api_version в SKILL.md
npm run gen:types               # типы из снимка
npm test                        # сборка + 129 тестов
```

`nalog doctor` сверяет `api_version` навыка с версией сервера и говорит, когда
навык пора обновить.

## Установка по харнессам

- [OpenClaw](install/openclaw.md)
- [Claude Code](install/claude-code.md)
- [Универсально](install/universal.md)

## Куда растёт

Первый слой — бухгалтерия. Первая биржевая интеграция — **Bybit** (только чтение:
сделки, вводы, выводы) в `integrations/bybit/`. Дальше добавляются другие
биржи, пулы и блокчейны, чтобы агент мог пройти всю цепочку «добыл → отправил →
продал → вывел» и записать фактические данные, а не пересказ.

## Лицензия

MIT — см. [LICENSE](LICENSE).
