# Install in Claude Code

You need the CLI on PATH and a skill the agent can see in the project context.

## 1. CLI

```bash
npm i -g github:GRinvest/nalog-miner-skill    # Node >= 20; dist/ is already built
nalog version
```

If this fails, clone the repo and use the committed `dist/` (see `install/openclaw.md`).
Set `SRC` to that clone. Do not assume `npm root -g` exists after a failed install.

## 2. Skill in the project

```bash
SRC="$(npm root -g)/nalog-miner-skill"
mkdir -p .claude/skills/nalog-miner-skill
cp "$SRC/SKILL.md" .claude/skills/nalog-miner-skill/
cp -r "$SRC/integrations" "$SRC/api" "$SRC/install" .claude/skills/nalog-miner-skill/
```

Copy the tree. `SKILL.md` links to `integrations/` and `api/openapi.json` beside it.
If `npm i -g` fails on `prepare`, see the local-build fallback in `install/openclaw.md`.

Or, if the project does not use a skills directory, add this line to `CLAUDE.md`:

```markdown
Mining accounting: read the skill at `<path>/SKILL.md` and work with `nalog …` commands.
Do not write your own HTTP client.
```

## 3. Key and check

```bash
printf '%s' "$KEY" | nalog key set     # ~/.config/nalog/keys.json (nalog section), mode 600
nalog doctor
```

The human creates the key in the cabinet (Settings → API). Do not put it in the
repository or in `CLAUDE.md`.

## 4. Check

Ask the agent to show balances: it must run `nalog balances`.
If the agent writes `curl`, the skill was not picked up — check the path to `SKILL.md`.

## Update

```bash
npm i -g github:GRinvest/nalog-miner-skill
SRC="$(npm root -g)/nalog-miner-skill"
cp "$SRC/SKILL.md" .claude/skills/nalog-miner-skill/
cp -r "$SRC/integrations" "$SRC/api" "$SRC/install" .claude/skills/nalog-miner-skill/
nalog doctor
```
