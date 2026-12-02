# Install in OpenClaw

You need two things: the **CLI on PATH** and the **skill in that agent's workspace**.
A `SKILL.md` without the CLI does not work — the agent will invent its own HTTP client.

## 1. Install the CLI

```bash
npm i -g github:GRinvest/nalog-miner-skill    # Node >= 20
nalog version
```

The repository ships a built `dist/`. A global install does not install TypeScript
(`typescript` is a devDependency). `prepare` sees the built CLI and skips the rebuild.
If this command fails, do not retry it. Use the fallback and set `SRC` to that directory:

```bash
git clone https://github.com/GRinvest/nalog-miner-skill.git /opt/nalog-miner-skill
cd /opt/nalog-miner-skill
npm install --ignore-scripts
# dist/ is already in the clone. Rebuild only if you change sources:
# node node_modules/typescript/bin/tsc -p tsconfig.json
chmod +x dist/src/cli.js
ln -sf /opt/nalog-miner-skill/dist/src/cli.js /usr/local/bin/nalog
SRC=/opt/nalog-miner-skill
nalog version
```

## 2. Find the agent id and the workspace

The agent id is **not** the workspace directory name. `main` lives in `main-agent`.
`openclaw config get agents.<id>` does not list agents. Use:

```bash
openclaw agents list --json
```

Take `id` and `workspace` from that JSON. Example: id `main`, workspace
`/root/.openclaw/workspaces/main-agent`.

## 3. Place the skill in that workspace

The canonical per-agent path is `<workspace>/skills/`. It wins over the shared
`~/.openclaw/skills`. Copy the tree, not only `SKILL.md`: the skill links to
`integrations/` and `api/openapi.json` beside it.

```bash
AGENT=main          # id from `agents list --json`, not the directory name
WS=/root/.openclaw/workspaces/main-agent
SRC="${SRC:-$(npm root -g)/nalog-miner-skill}"
DEST="$WS/skills/nalog-miner-skill"
mkdir -p "$DEST"
cp "$SRC/SKILL.md" "$DEST/"
cp -r "$SRC/integrations" "$SRC/api" "$SRC/install" "$DEST/"
```

If the global install failed, `SRC` must be the fallback directory from step 1.
`$(npm root -g)` is empty in that case.

## 4. Check that the skill was picked up

A running session does not see a new skill until the **next turn**. Do not restart
the gateway. Start a new turn, then:

```bash
openclaw skills list --json --agent "$AGENT"
nalog skill check --dir "$DEST"
```

The JSON entry must show `nalog-miner-skill` and the same `workspace`.
`nalog skill check` compares `api_version` in `SKILL.md` with the CLI contract and,
when a key is set, with the server. It also checks that `api/` and `integrations/`
sit next to `SKILL.md`.

## 5. Key and doctor

The human creates the key: cabinet → Settings → API (`cb_live_…`).

```bash
printf '%s' "$KEY" | nalog key set
nalog doctor
nalog keys --check
```

`nalog keys` lists configured services without values. `--check` calls each service
and reports whether the key works (Bybit: `readOnly=1`). Do not put the key in the
workspace, the repository, or command arguments.

## 6. Check that the agent uses the CLI

Ask the agent to show balances. It must run `nalog balances`, not write `curl`.

## Update

```bash
npm i -g github:GRinvest/nalog-miner-skill
SRC="$(npm root -g)/nalog-miner-skill"
DEST="$WS/skills/nalog-miner-skill"
cp "$SRC/SKILL.md" "$DEST/"
cp -r "$SRC/integrations" "$SRC/api" "$SRC/install" "$DEST/"
nalog skill check --dir "$DEST"
nalog doctor
```

Start a new turn after the copy. `doctor` reports when the API contract is behind
the server, not when the package number differs.
