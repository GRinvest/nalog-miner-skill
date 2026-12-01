# Универсальная установка (любой харнесс)

Нужен Node >= 20. Всё остальное — три шага.

## 1. CLI

```bash
npm i -g github:GRinvest/nalog-miner-skill
nalog version
```

Если глобальная установка недоступна:

```bash
git clone https://github.com/GRinvest/nalog-miner-skill.git
cd nalog-miner-skill && npm install
node dist/cli.js doctor      # все команды в этом виде
```

## 2. Ключ

Человек создаёт ключ в кабинете: Настройки → API (`cb_live_…`).

```bash
printf '%s' "$KEY" | nalog key set     # ~/.config/nalog/keys.json (секция nalog), права 600
nalog doctor
```

Ключ не кладётся в репозиторий, в аргументы команд и в логи.
Альтернатива файлу — переменная `NALOG_API_KEY`.

## 3. Навык в контекст агента

Отдай агенту `SKILL.md` любым способом, который умеет харнесс:

- каталог навыков (`skills/<name>/SKILL.md`);
- файл инструкций проекта (`AGENTS.md`, `CLAUDE.md`, `.cursorrules`) — ссылкой на навык;
- просто вложение в первый запрос.

Обязательная формулировка для агента:

> Учёт майнинга: читай `SKILL.md` и работай командами `nalog …`.
> Свой HTTP-клиент и `curl` не пиши.

## Проверка

Попроси агента показать остатки. Он должен выполнить `nalog balances`.
Если агент пишет свой запрос — навык не подхватился или `nalog` не на PATH
в том окружении, где агент вызывает команды.

## Обновление

```bash
npm i -g github:GRinvest/nalog-miner-skill
nalog doctor        # скажет, если навык отстал от версии API
```
