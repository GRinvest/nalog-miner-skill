# Install in OpenClaw

You need two things: the **CLI on PATH** and the **skill in the agent's skills directory**.
A `SKILL.md` without the CLI does not work — the agent will invent its own HTTP client.

## 1. Install the CLI

```bash
npm i -g github:GRinvest/nalog-miner-skill    # Node >= 20, build runs automatically
nalog version
```

`prepare` calls `node node_modules/typescript/bin/tsc`, not a `tsc` on PATH.
If install still fails (a broken global `tsc`, or `prepare` exits), build locally:

```bash
git clone https://github.com/GRinvest/nalog-miner-skill.git /opt/nalog-miner-skill
cd /opt/nalog-miner-skill
npm install --ignore-scripts
node node_modules/typescript/bin/tsc -p tsconfig.json
chmod +x dist/src/cli.js
ln -sf /opt/nalog-miner-skill/dist/src/cli.js /usr/local/bin/nalog
nalog version
```

## 2. Place the skill for the agent

OpenClaw finds `SKILL.md` under the workspace `skills/`. The skill links to
`integrations/` and `api/openapi.json` next to that file, so copy the tree, not
only `SKILL.md`.

The agent id is the workspace directory name (`ls ~/.openclaw/workspaces`).
`devops` below is an example, not a required name.

```bash
AGENT=devops
SRC="$(npm root -g)/nalog-miner-skill"
DEST=~/.openclaw/workspaces/$AGENT/skills/nalog-miner-skill
mkdir -p "$DEST"
cp "$SRC/SKILL.md" "$DEST/"
cp -r "$SRC/integrations" "$SRC/api" "$SRC/install" "$DEST/"
openclaw skills list --agent "$AGENT" | grep nalog
```

`grep` must print `nalog-miner-skill`. If it does not, the agent will not see the skill.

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
SRC="$(npm root -g)/nalog-miner-skill"
DEST=~/.openclaw/workspaces/$AGENT/skills/nalog-miner-skill
cp "$SRC/SKILL.md" "$DEST/"
cp -r "$SRC/integrations" "$SRC/api" "$SRC/install" "$DEST/"
nalog doctor
```

`doctor` reports when the skill version is behind the server.
