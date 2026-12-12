# Service integrations

Each integration is a separate service in its own folder `integrations/<service>/`:

- `README.md` — a self-contained instruction for the agent for that service;
- `<service>.ts` — code (transport only, no business logic);
- `<service>.test.mjs` — tests.

The root [`SKILL.md`](../SKILL.md) describes only the accounting app and links
here. Do not add integration content to the root skill — there will be hundreds of services.

## Catalog

| Service | Status | What it does | README |
|---|---|---|---|
| Bybit | ready | read-only: trade, deposit, and withdrawal history; key must have readOnly=1 | [bybit/README.md](bybit/README.md) |
| SafeTrade | ready | read-only: trade, deposit, and withdrawal history; GET allowlist, key with minimal permissions | [safetrade/README.md](safetrade/README.md) |
| Ankr RPC | ready | chain, read-only: address balance (native/token), incoming/outgoing transfers; BSC, USDT BEP20 | [ankr/README.md](ankr/README.md) |
| Ourbit | partially enabled | read-only; only `trades` works — `account`/`deposits`/`withdrawals` are implemented but switched off (key scope 700007, cannot be changed now); signed GET allowlist | [ourbit/README.md](ourbit/README.md) |

## Keys — one file for every service

`~/.config/nalog/keys.json` (mode 600), one section per service:

```json
{
  "nalog": { "apiKey": "cb_live_…" },
  "bybit": { "apiKey": "…", "apiSecret": "…" }
}
```

As integrations are added, sections are added to the same file.
`nalog keys` lists configured services (no values). Legacy files
`api.key` / `bybit.json` are read as a fallback and absorbed into `keys.json`
on write. Keys never go into the repository.

## How to add a new integration

1. Folder `integrations/<service>/`: README.md, code, tests.
2. Commands go into the same `nalog` CLI (subcommand `<service>`); keys go into a
   section of `keys.json`.
3. A link in the catalog above and in the section 8 table of the root SKILL.md.
4. Read-only by default; write operations only on an explicit request from the
   human and with a separate approval.
5. No business logic in the integration: rates, FIFO, and taxes are computed by the accounting server.
