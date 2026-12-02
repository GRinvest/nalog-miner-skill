# Bybit — integration (READ-ONLY)

Part of the `nalog-miner-skill` package. Accounting rules live in the root [`SKILL.md`](../../SKILL.md);
this file is only about Bybit.

> **Ask the human for a READ-ONLY key** (`readOnly=1`). Never ask for a write
> key. Bybit still lists Contract, Spot, and Wallet on a read-only key so
> orders and history are visible; those entries are not trade rights. A
> read-only key cannot place orders, withdraw, or transfer. The code allowlists
> 4 GET paths and has no POST. If `readOnly` is not 1, the CLI refuses (exit 3).

## What it does

- Trade history (`execution/list`), deposits (`deposit/query-record`),
  withdrawals (`withdraw/query-record`), key check (`user/query-api`).
- Cursor pagination, automatic splitting of a date range to fit API limits.
- `rows` are raw Bybit records, not recomputed: rates, FIFO, and taxes are
  computed by the accounting server.

## Key

How the human creates the key: Bybit → API Management → Create New Key →
**Read-Only** (system-generated, HMAC), IP whitelist optional. Permission
lists on that key are visibility for orders and history, not write rights.
They pass the agent `apiKey` + `apiSecret`.

```bash
echo '{"apiKey":"…","apiSecret":"…"}' | nalog bybit key set   # keys.json, bybit section, mode 600
nalog bybit doctor          # checks readOnly=1; otherwise exit 3
```

The key lives in the shared file `~/.config/nalog/keys.json` (600), section
`bybit`. Alternative: `BYBIT_API_KEY` + `BYBIT_API_SECRET`.
Do not put it in the repo, command arguments, or logs.

## Commands

```bash
nalog bybit trades --category spot --from 2026-11-01 --to 2026-11-30 [--symbol BTCUSDT] [--base-coin BTC]
nalog bybit deposits --coin USDT --from 2026-11-01 --to 2026-11-30
nalog bybit withdrawals --withdraw-type 2 --from 2026-11-01 --to 2026-11-30
```

- `--from`/`--to` (YYYY-MM-DD) are set together or both omitted. The range is
  split into windows to fit API limits: trades ≤7 days, deposits/withdrawals <30 days.
- `--category`: `spot` (default), `linear`, `inverse`, `option`.
- `--withdraw-type`: `0` on-chain, `1` off-chain (internal), `2` all (default).
- `--max-pages N` — pagination fuse (default 50). `truncated:true` in the
  response means more pages exist — narrow the range or raise the limit.
- Output: `{source:"bybit", kind, count, pages, truncated, windows, rows}`.

## How to turn facts into journal rows

Bybit history is **evidence**, not ready-made journal rows. The agent takes a
fact and records it with `nalog add journal` (root SKILL.md, section 5),
following every rule in section 4 (amounts as strings, wallet required, txid,
closed periods).

- **Trades** (`trades`): `side` Buy/Sell, `execPrice`, `execQty`, `execFee`,
  `feeCurrency`, `execTime` (ms), `symbol`, `orderId`, `execId`.
  A crypto-to-crypto spot swap → `type:"swap"`, `txid` = `execId`/`orderId`.
  A fiat sale on Bybit goes through P2P — this read-only API does not return it;
  ask the human for `rubReceived` (how much actually arrived on the card).
- **Deposits** (`deposits`): `coin`, `chain`, `amount`, `txID`, `status`,
  `successAt`, `toAddress` → `type:"transfer"` TO the exchange, `txid` = `txID`.
  Record as a completed fact only when `status:3` (success) or `10012`.
  `1`/`2` are in progress, `4` is failed, `7xxxx` is a rollback: do not record as income.
- **Withdrawals** (`withdrawals`): `coin`, `chain`, `amount`, `withdrawFee`, `txID`,
  `status` (string), `toAddress`, `createTime`, `withdrawId`, `withdrawType`
  → `type:"transfer"` FROM the exchange, `txid` = `txID`. A completed fact is
  `status:"success"`; on failed/cancelled `txID` is empty — do not record.

Operation date from ms fields (`execTime`/`successAt`/`createTime`) → YYYY-MM-DD.
Before writing — `nalog balances` and `nalog periods` (do not touch a closed period).

## Errors and geo

- Exit 3 — key is not read-only / wrong / revoked. Ask the human to recreate
  a Read-Only key.
- Exit 4 — Bybit rate limit; the CLI honors `Retry-After`.
- HTTP 403 from Bybit — IP is in a blocked location (US/mainland China) or the
  key has no access. Need an egress in a supported country.
- `retCode != 0` — `retMsg` is passed through as-is; read it and fix the request.

## Code and tests

`bybit.ts` — transport: HMAC signature for GET, path allowlist, pagination,
date windows, read-only gate. `bybit.test.mjs` — tests. No business logic.
