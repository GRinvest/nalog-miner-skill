# SafeTrade — integration (READ-ONLY)

Part of the `nalog-miner-skill` package. Accounting rules live in the root [`SKILL.md`](../../SKILL.md);
this file is only about SafeTrade (safe.trade).

> **Ask the human for a key with minimal permissions and an IP whitelist.** The
> integration cannot trade or withdraw — the code allowlists 4 GET paths and
> has no POST. Unlike Bybit, SafeTrade has **no key-permissions endpoint**, so
> read-only is guaranteed by the code structure, not by a preflight. `doctor`
> only checks that the key works (`members/me`).

## What it does

- Trade history (`/trade/market/trades`), deposits (`/trade/account/deposits`),
  withdrawals (`/trade/account/withdraws`), key check (`/trade/account/members/me`).
- Page/limit pagination, `--from`/`--to` → Unix seconds.
- `rows` are raw SafeTrade records. Rates, FIFO, and taxes are computed by the accounting server.

Contract: public swagger `https://safe.trade/api/v2/trade/public/swagger.json`
(basePath `/api/v2`). The snapshot is not stored in the repo: it is a development
working file, code and tests do not read it, and a stale copy would mislead.
Operational facts are in this README; the full swagger is at the URL
(browser/proxy: a direct request from datacenter IPs is cut by Cloudflare).

## Key and signature

The human creates the key: safe.trade → API settings. **2FA must be on**,
the secret is shown once. **Add trusted IPs when creating the key** — without
them the SafeTrade API does not work (owner rule, verified live). The whitelist
must include the agent's actual egress IP: if traffic goes through a tunnel or
proxy, that is the tunnel egress, not the local address. Check egress:
`curl https://api.ipify.org`. When egress changes, update the whitelist,
otherwise `authz.apikey_untrusted_ip` (exit 3). Ask for minimal permissions.

```bash
echo '{"apiKey":"…","apiSecret":"…"}' | nalog safetrade key set   # keys.json, safetrade section, mode 600
nalog safetrade doctor        # key check via members/me
```

The key lives in the shared file `~/.config/nalog/keys.json` (600), section
`safetrade`. Alternative: `SAFETRADE_API_KEY` + `SAFETRADE_API_SECRET`.
Do not put it in the repo, command arguments, or logs.

Signature (the CLI does this, do not sign by hand): headers `X-Auth-Apikey` (kid),
`X-Auth-Nonce` (Unix ms), `X-Auth-Signature` = `hex(HMAC-SHA256(secret, nonce + kid))`,
no separator. **The nonce is single-use**: the server rejects a repeated nonce
(`authz.invalid_nonce`), so every attempt (including retries) gets a fresh
strictly increasing nonce. The window is ±5 seconds from server time: keep the
clock synced (NTP), otherwise `authz.nonce_expired`.

## Commands

```bash
nalog safetrade trades --market btcusdt --side sell --from 2026-11-01 --to 2026-11-30
nalog safetrade deposits --coin usdt --from 2026-11-01 --to 2026-11-30
nalog safetrade withdrawals --type onchain --from 2026-11-01 --to 2026-11-30
```

- `--from`/`--to` (YYYY-MM-DD) are set together or both omitted; end of day is
  inclusive. The swagger has no range-length limit — pagination bounds the volume.
- `trades`: `--market` (for example `btcusdt`), `--side` (`buy`/`sell`).
- `deposits`: `--coin`, `--status` (submitted, canceled, rejected, accepted,
  processing, skipped, collecting, collected, fee_collecting, fee_processing,
  fee_collected, errored).
- `withdrawals`: `--coin`, `--type` (`onchain`/`internal`), `--status` (prepared,
  canceled, accepted, skipped, to_reject, rejected, processing, under_review,
  succeed, failed, errored, confirming).
- `--limit` (1–100, default 100), `--max-pages N` (fuse, default 50).
  `truncated:true` — more pages exist: narrow the range.
- Output: `{source:"safetrade", kind, count, pages, truncated, rows}`.

## How to turn facts into journal rows

SafeTrade history is **evidence**, not ready-made journal rows. The agent takes
a fact and records it with `nalog add journal` (root SKILL.md, section 5),
following section 4. **Amounts in SafeTrade responses are numbers**; pass them
to the accounting app as strings (`"32.5"`). Dates `created_at`/`completed_at` (ISO) → YYYY-MM-DD.

- **Trades** (`trades`): `market` (btcusdt), `side` (buy/sell), `price`, `amount`,
  `total`, `fee`, `fee_currency`, `created_at`, `id`, `order_id`.
  A crypto-to-crypto exchange swap → `type:"swap"`. By the accounting rules a swap
  from an exchange does not require a txid (both wallets null); put `id`/`order_id`
  in the operation comment if you need a link to the fact. For a fiat sale, ask
  the human for `rubReceived` (how much actually arrived on the card).
- **Deposits** (`deposits`): `currency`, `amount`, `txid`, `credited` (boolean),
  `completed_at`, `status`, `from_address`, `address` → `type:"transfer"` TO
  the exchange, `txid` = `txid`. **A completed fact is only `credited:true`**
  (and `completed_at` set); collecting/processing are not income yet.
- **Withdrawals** (`withdrawals`): `currency_id`, `amount`, `fee`, `txid` (if empty —
  `tid`), `rid` (destination address), `status`, `type` (onchain/internal),
  `created_at`, `completed_at` → `type:"transfer"` FROM the exchange, `txid` = `txid`/`tid`.
  **A completed fact is `status:"succeed"`**; failed/canceled/errored — do not record.

Before writing — `nalog balances` and `nalog periods` (do not touch a closed period).

## Errors and geo

- Exit 3 — key is wrong/revoked/IP not in the whitelist. `authz.*` text is passed through:
  `invalid_nonce` (repeated nonce), `nonce_expired` (clock), `invalid_signature`,
  `apikey_not_active`, `apikey_untrusted_ip`.
- Exit 2 — 422, invalid parameters; exit 4 — 429, the CLI honors `Retry-After`.
- **Cloudflare**: the public swagger path is cut by Cloudflare (403 from datacenter
  IPs). Private API endpoints with a key and a whitelisted egress IP worked
  (verified live 2026-12-02; host traffic goes through a tunnel). If 403 appears
  on the API, a permitted egress is required; put that egress IP in the key whitelist.

## Code and tests

`safetrade.ts` — transport: signature, allowlist, a fresh nonce per attempt,
page/limit pagination, date windows. `safetrade.test.mjs` — tests. No business logic.
