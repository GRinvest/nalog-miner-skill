# Install in Claude Code

You need the CLI on PATH and a skill the agent can see in the project context.

## 1. CLI

```bash
npm i -g github:GRinvest/nalog-miner-skill    # Node >= 20
nalog version
```

## 2. Skill in the project

```bash
SKILL="$(npm root -g)/nalog-miner-skill/SKILL.md"
mkdir -p .claude/skills/nalog-miner-skill
cp "$SKILL" .claude/skills/nalog-miner-skill/SKILL.md
```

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
cp "$(npm root -g)/nalog-miner-skill/SKILL.md" .claude/skills/nalog-miner-skill/SKILL.md
nalog doctor
```
