# Install in OpenClaw

You need two things: the **CLI on PATH** and the **skill in the agent's skills directory**.
A `SKILL.md` without the CLI does not work — the agent will invent its own HTTP client.

## 1. Install the CLI

```bash
npm i -g github:GRinvest/nalog-miner-skill    # Node >= 20, build runs automatically
nalog version
```

## 2. Place the skill for the agent

OpenClaw finds a skill as `SKILL.md` with front matter under the workspace `skills/`:

```bash
AGENT=devops    # your agent name
mkdir -p ~/.openclaw/workspaces/$AGENT/skills/nalog-miner-skill
cp "$(npm root -g)/nalog-miner-skill/SKILL.md" \
   ~/.openclaw/workspaces/$AGENT/skills/nalog-miner-skill/SKILL.md
```

## 3. Key and check

The human creates the key: cabinet → Settings → API (`cb_live_…`).

```bash
printf '%s' "$KEY" | nalog key set     # ~/.config/nalog/keys.json (nalog section), mode 600
nalog doctor                          # key, API version, subscription, periods
```

Do not put the key in the workspace, the repository, or command arguments.
If the harness injects the environment, set `NALOG_API_KEY` instead of the file.

## 4. Check that the agent actually uses the CLI

Ask the agent to show balances. It must run `nalog balances`, not write `curl`.
If the agent writes its own request, the skill was not picked up: check the path
to `SKILL.md` and that `nalog` is available in the same environment where the agent runs commands.

## Update

```bash
npm i -g github:GRinvest/nalog-miner-skill
cp "$(npm root -g)/nalog-miner-skill/SKILL.md" \
   ~/.openclaw/workspaces/$AGENT/skills/nalog-miner-skill/SKILL.md
nalog doctor
```

`doctor` reports when the skill version is behind the server.
