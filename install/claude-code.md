# Установка в Claude Code

Нужны CLI на PATH и навык, который агент увидит в контексте проекта.

## 1. CLI

```bash
npm i -g github:GRinvest/nalog-miner-skill    # Node >= 20
nalog version
```

## 2. Навык в проект

```bash
SKILL="$(npm root -g)/nalog-miner-skill/SKILL.md"
mkdir -p .claude/skills/crypto-buhgalteria
cp "$SKILL" .claude/skills/crypto-buhgalteria/SKILL.md
```

Либо, если проект не использует каталог skills, добавь в `CLAUDE.md` строку:

```markdown
Учёт майнинга: читай навык `<путь>/SKILL.md` и работай командами `nalog …`.
Свой HTTP-клиент не пиши.
```

## 3. Ключ и проверка

```bash
printf '%s' "$KEY" | nalog key set     # ~/.config/nalog/keys.json (секция nalog), права 600
nalog doctor
```

Ключ создаёт человек в кабинете (Настройки → API). В репозиторий и в `CLAUDE.md`
его класть нельзя.

## 4. Проверка

Попроси агента показать остатки: он должен выполнить `nalog balances`.
Если агент пишет `curl` — навык не подхватился, проверь путь к `SKILL.md`.

## Обновление

```bash
npm i -g github:GRinvest/nalog-miner-skill
cp "$(npm root -g)/nalog-miner-skill/SKILL.md" .claude/skills/crypto-buhgalteria/SKILL.md
nalog doctor
```
