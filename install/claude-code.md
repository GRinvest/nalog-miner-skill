# Install in Claude Code

You need the CLI on PATH and a skill tree the agent can see in the project.

## 1. CLI

Do not use `npm i -g github:...`: npm 11 exits 0 but leaves a dangling binary
(verified). `dist/` is committed, so clone and link:

```bash
git clone --depth 1 https://github.com/GRinvest/nalog-miner-skill.git /opt/nalog-miner-skill
chmod +x /opt/nalog-miner-skill/dist/src/cli.js
ln -sf /opt/nalog-miner-skill/dist/src/cli.js /usr/local/bin/nalog
nalog version
readlink -f "$(command -v nalog)"     # must print an existing dist/src/cli.js
```

If `nalog` is not found or the target is dangling, the install failed — repeat the
steps, or remove a dangling entry shown by `which -a nalog`.

## 2. Skill in the project

```bash
SRC=/opt/nalog-miner-skill
DEST=.claude/skills/nalog-miner-skill
mkdir -p "$DEST"
cp -r "$SRC/SKILL.md" "$SRC/integrations" "$SRC/api" "$SRC/install" "$SRC/README.md" "$DEST/"
```

Copy the tree, not only `SKILL.md`: its links to `integrations/` and `api/openapi.json`
are relative to the skill directory. `nalog skill install --workspace <path>` does the
same for workspace-style harnesses.

Or, if the project does not use a skills directory, add this line to `CLAUDE.md`:

```markdown
Mining accounting: read the skill at `<path>/SKILL.md` and work with `nalog …` commands.
Do not write your own HTTP client.
```

## 3. Key and check

```bash
printf '%s' "$KEY" | nalog key set     # ~/.config/nalog/keys.json (nalog section), mode 600
nalog doctor
nalog keys --check
```

The human creates the key in the cabinet (Settings → API). Do not put it in the
repository or in `CLAUDE.md`. `doctor` covers the accounting key only; `keys --check`
polls exchanges and blockchains too.

## 4. Check

Ask the agent to show balances: it must run `nalog balances`.
If the agent writes `curl`, the skill was not picked up — check the path to `SKILL.md`
and start a new session.

## Update

```bash
git -C /opt/nalog-miner-skill pull --ff-only
cp -r /opt/nalog-miner-skill/{SKILL.md,integrations,api,install,README.md} .claude/skills/nalog-miner-skill/
nalog doctor
```
