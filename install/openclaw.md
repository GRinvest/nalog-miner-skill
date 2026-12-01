# Установка в OpenClaw

Нужны две вещи: **CLI на PATH** и **навык в каталоге skills** агента.
Один `SKILL.md` без CLI не работает — агент начнёт изобретать свой HTTP-клиент.

## 1. Поставить CLI

```bash
npm i -g github:GRinvest/nalog-miner-skill    # Node >= 20, сборка выполняется сама
nalog version
```

## 2. Положить навык агенту

OpenClaw находит навык как `SKILL.md` с front matter в `skills/` рабочего пространства:

```bash
AGENT=devops    # имя своего агента
mkdir -p ~/.openclaw/workspaces/$AGENT/skills/crypto-buhgalteria
cp "$(npm root -g)/nalog-miner-skill/SKILL.md" \
   ~/.openclaw/workspaces/$AGENT/skills/crypto-buhgalteria/SKILL.md
```

## 3. Ключ и проверка

Ключ создаёт человек: кабинет → Настройки → API (`cb_live_…`).

```bash
printf '%s' "$KEY" | nalog key set     # ~/.config/nalog/keys.json (секция nalog), права 600
nalog doctor                          # ключ, версия API, подписка, периоды
```

Ключ не кладётся в воркспейс, в репозиторий и в аргументы команд.
Если харнесс прокидывает окружение, можно вместо файла задать `NALOG_API_KEY`.

## 4. Проверка, что агент действительно пользуется CLI

Попроси агента: «покажи остатки». Он должен выполнить `nalog balances`, а не
писать `curl`. Если агент пишет свой запрос — навык не подхватился: проверь путь
к `SKILL.md` и что `nalog` доступен в том же окружении, где агент вызывает команды.

## Обновление

```bash
npm i -g github:GRinvest/nalog-miner-skill
cp "$(npm root -g)/nalog-miner-skill/SKILL.md" \
   ~/.openclaw/workspaces/$AGENT/skills/crypto-buhgalteria/SKILL.md
nalog doctor
```

`doctor` скажет, если версия навыка отстала от сервера.
