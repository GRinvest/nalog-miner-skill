# Install in OpenClaw

You need two things: the **CLI on PATH** and the **skill tree in that agent's workspace**.
A `SKILL.md` without the CLI does not work — the agent will invent its own HTTP client.

## 1. Install the CLI

**Do not use `npm i -g github:GRinvest/nalog-miner-skill`.** Verified with npm 11.16.0:
it exits 0 and prints `added 1 package`, but installs a symlink into npm's temporary
git clone (`_cacache/tmp/git-clone...`) that npm deletes immediately. The result is a
dangling binary and `nalog: not found`. A successful exit code proves nothing here.

Use the repository script (no npm, no build — `dist/` is committed):

```bash
curl -fsSL https://raw.githubusercontent.com/GRinvest/nalog-miner-skill/main/scripts/install.sh | bash
```

Or the same steps manually:

```bash
git clone --depth 1 https://github.com/GRinvest/nalog-miner-skill.git /opt/nalog-miner-skill
chmod +x /opt/nalog-miner-skill/dist/src/cli.js
ln -sf /opt/nalog-miner-skill/dist/src/cli.js /usr/local/bin/nalog
nalog version
```

A network/DNS error on the first clone (`Could not resolve host`) is transient: retry
once. A build or symlink error is not transient: fix the path, do not retry blindly.

## 2. Verify — mandatory

```bash
nalog version                            # JSON: package version and api version
readlink -f "$(command -v nalog)"        # must print an existing dist/src/cli.js
```

If `nalog: not found` or the target does not exist, the install failed — return to step 1.
The repository ships a built `dist/`, so no `npm install` and no `tsc` are needed.
npm 11 may warn `1 package has install scripts not yet covered by allowScripts
(prepare: node scripts/prepare.mjs)` — that is expected and harmless when the package
already contains `dist/`.

PATH trap: `/usr/bin` can come before `/usr/local/bin`, so a dangling `/usr/bin/nalog`
shadows a working install. Check and remove:

```bash
which -a nalog
for p in $(which -a nalog 2>/dev/null); do [ -e "$p" ] || { echo "dangling: $p"; rm -f "$p"; }; done
```

## 3. Find the agent id and workspace

The agent id is **not** the workspace directory name (`main` lives in `main-agent`).
`openclaw config get agents.<id>` does not list agents. Use:

```bash
openclaw agents list --json
```

Take `id` and `workspace` from that JSON. Example: id `main`, workspace
`/root/.openclaw/workspaces/main-agent`.

## 4. Put the skill in the workspace

Canonical location for a per-agent install: `<workspace>/skills/nalog-miner-skill/`.
The managed `/root/.openclaw/skills` is shared between agents; for one agent use the
workspace copy, because that is the directory OpenClaw resolves for that workspace.

```bash
nalog skill install --workspace "$WORKSPACE"
```

The command copies `SKILL.md`, `integrations/`, `api/`, `install/`, `README.md` and
`CHANGELOG.md`, then prints the verification commands. Manual equivalent:

```bash
DEST="$WORKSPACE/skills/nalog-miner-skill"
mkdir -p "$DEST"
cp -r "$SRC/SKILL.md" "$SRC/integrations" "$SRC/api" "$SRC/install" "$SRC/README.md" "$SRC/CHANGELOG.md" "$DEST/"
```

Copying only `SKILL.md` is not enough: its links to `integrations/<service>/README.md`
and `api/openapi.json` are relative to the skill directory.

## 5. Verify the skill

```bash
nalog skill check --dir "$WORKSPACE/skills/nalog-miner-skill"
openclaw skills list --json --agent <id>
```

`skill check` compares `api_version` in `SKILL.md` with the CLI contract and, when a
key is configured, with the server.

A **running session does not re-read the skill registry**: start a new session or a new
turn. The gateway does not need a restart.

## 6. Keys and readiness

```bash
printf '%s' "$KEY" | nalog key set
nalog doctor
nalog keys --check
```

`doctor` covers the accounting key only. `keys --check` polls every configured exchange
and blockchain service; run it too, otherwise the first broken integration surfaces in
the middle of real work.
