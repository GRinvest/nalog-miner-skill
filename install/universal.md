# Universal install (any harness)

Node >= 20 is required. Everything else is three steps.

## 1. CLI

```bash
npm i -g github:GRinvest/nalog-miner-skill
nalog version
```

If a global install is not available, or `prepare` fails (`tsc` on PATH is broken):

```bash
git clone https://github.com/GRinvest/nalog-miner-skill.git
cd nalog-miner-skill && npm install --ignore-scripts
node node_modules/typescript/bin/tsc -p tsconfig.json
chmod +x dist/src/cli.js
node dist/src/cli.js doctor      # every command in this form
```

## 2. Key

The human creates the key in the cabinet: Settings → API (`cb_live_…`).

```bash
printf '%s' "$KEY" | nalog key set     # ~/.config/nalog/keys.json (nalog section), mode 600
nalog doctor
```

Do not put the key in the repository, command arguments, or logs.
Alternative to the file: the `NALOG_API_KEY` variable.

## 3. Skill in the agent context

Give the agent `SKILL.md` by whatever method the harness supports:

- a skills directory (`skills/<name>/SKILL.md`);
- a project instruction file (`AGENTS.md`, `CLAUDE.md`, `.cursorrules`) — a link to the skill;
- just an attachment on the first request.

Required wording for the agent:

> Mining accounting: read `SKILL.md` and work with `nalog …` commands.
> Do not write your own HTTP client or use `curl`.

## Check

Ask the agent to show balances. It must run `nalog balances`.
If the agent writes its own request, the skill was not picked up, or `nalog` is not on PATH
in the environment where the agent runs commands.

## Update

```bash
npm i -g github:GRinvest/nalog-miner-skill
nalog doctor        # reports if the skill is behind the API version
```
