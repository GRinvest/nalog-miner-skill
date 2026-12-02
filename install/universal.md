# Universal install (any harness)

Node >= 20 is required. `dist/` is committed — no build, no TypeScript.

## 1. CLI

Do not use `npm i -g github:...`: npm 11 exits 0 but leaves a dangling binary (verified).

```bash
git clone --depth 1 https://github.com/GRinvest/nalog-miner-skill.git /opt/nalog-miner-skill
chmod +x /opt/nalog-miner-skill/dist/src/cli.js
ln -sf /opt/nalog-miner-skill/dist/src/cli.js /usr/local/bin/nalog
nalog version
readlink -f "$(command -v nalog)"     # must print an existing dist/src/cli.js
```

Network/DNS error on clone: retry once. A dangling `/usr/bin/nalog` can shadow the
install — check `which -a nalog` and remove dangling entries.

## 2. Key

The human creates the key in the cabinet: Settings → API (`cb_live_…`).

```bash
printf '%s' "$KEY" | nalog key set     # ~/.config/nalog/keys.json (nalog section), mode 600
nalog doctor
nalog keys --check
```

Do not put the key in the repository, command arguments, or logs.
Alternative to the file: the `NALOG_API_KEY` variable.

## 3. Skill in the agent context

Give the agent the whole tree — `SKILL.md` links to `integrations/` and `api/openapi.json`
beside it. `nalog skill install --workspace <path>` copies it for workspace harnesses.
Otherwise point the harness at the skill directory:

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
git -C /opt/nalog-miner-skill pull --ff-only
nalog doctor        # reports if the skill is behind the API version
```
