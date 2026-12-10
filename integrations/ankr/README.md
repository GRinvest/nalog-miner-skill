# Ankr RPC — chain integration (READ-ONLY)

Part of the `nalog-miner-skill` package. Accounting rules live in the root [`SKILL.md`](../../SKILL.md);
this file is only about Ankr RPC (https://www.ankr.com/rpc/).

> The integration **cannot move funds**: a read-only JSON-RPC method allowlist,
> and no send-transaction methods in the code. The integration does NOT store a
> wallet private key and signs nothing. **An Ankr API key is not a wallet key.**

## What it does

- Address balance: native (BNB/ETH) and a token (default USDT BEP20 on BSC).
- Incoming/outgoing token transfers via the `Transfer` event (`eth_getLogs`):
  what arrived at the address, how much, in which transaction.
- **A single transaction by hash**: `eth_getTransactionByHash` +
  `eth_getTransactionReceipt` — status (success/failed), native value, gas used,
  the fee in BNB/ETH, the method selector, and **every Transfer the transaction
  emitted with from/to/amount decoded**. This is the answer to "what does this
  txid actually mean" — for a USDT withdrawal the outer `to` is the token contract,
  while the real recipient lives in the logs.
- `chainId` and the latest block — to check the key and the chain.

Why: after an exchange withdrawal (Bybit → USDT BEP20), see what actually
arrived at the wallet and record the fact in the journal with the transaction txid.

## Key (required)

Ankr public access is closed: any call without a key returns `-32000 Unauthorized`.
**The key is free**: https://www.ankr.com/rpc/ (create an account → API key).
Endpoint: `https://rpc.ankr.com/<chain>/<key>`, default chain `bsc`.

```bash
# The Ankr dashboard hands you an endpoint URL with the key embedded — key set accepts it as-is:
echo '{"endpoint":"https://rpc.ankr.com/multichain/<key>"}' | nalog ankr key set
# or a bare key/URL: echo '{"apiKey":"…"}' | nalog ankr key set
nalog ankr doctor                            # chainId (bsc=56) + latest block
```

The key is extracted from the URL automatically (last path segment). The same key
works on per-chain paths `rpc.ankr.com/<chain>/<key>` — verified live;
the integration uses those (bsc by default).

The key lives in the shared file `~/.config/nalog/keys.json` (600), section
`ankr`. Alternative: `ANKR_API_KEY`. Do not put it in the repo, arguments, or logs.

## Commands

```bash
nalog ankr balance --address 0x…                          # USDT BEP20 (default token)
nalog ankr balance --address 0x… --native                 # BNB
nalog ankr balance --address 0x… --token 0x… [--chain bsc]
nalog ankr transfers --address 0x…                        # incoming USDT, last 10000 blocks
nalog ankr transfers --address 0x… --direction out|all [--token 0x…]
nalog ankr transfers --address 0x… --from-block N --to-block N [--max-chunks N]

nalog ankr tx 0x<64 hex>                                   # one transaction by hash
nalog ankr tx --hash 0x<64 hex> [--token 0x…] [--chain bsc]
```

- `tx`: `found:false` for an unknown hash (not an error — a tx that is not mined
  yet also returns empty). Transfers are decoded only from `Transfer` logs in the
  receipt, so an ERC-20/BEP-20 move shows the true recipient and the amount with
  the token's decimals. If a token contract does not answer `symbol()`/`decimals()`,
  `symbol`/`decimals`/`valueDecimal` are `null` and only `valueRaw` is filled.

- `transfers`: `--direction in` (default) — what arrived AT the address; `out` —
  what left; `all` — both. Range: `--blocks N` (default 10000, back from the latest
  block) or an exact `--from-block`/`--to-block`. Split into 5000-block requests,
  fuse `--max-chunks` (default 20); `truncated:true` — the range was not fully
  read, narrow it.
- Default token is canonical **USDT (BEP20) on BSC**:
  `0x55d398326f99059fF775485246999027B3197955`. **Decimals = 18** (not 6, as on
  Ethereum/Tron). `balance` reads `symbol()`/`decimals()` from the contract —
  a self-check: a wrong token address shows a different symbol.
- Output: `{chain, address, token:{contract,symbol,decimals}, direction, count,
  chunks, truncated, rows}`; a transfer row: `{from, to, value (base units),
  valueDecimal, contract, txHash, blockNumber, logIndex}`.

## TORPC (token-efficient JSON-RPC)

Ankr supports a response-compression layer (https://www.ankr.com/docs/agentic-rpc/torpc/):
request header `Accept-Token-Tier: 0|1|2`, response `Token-Tier: <applied>`.
The tier is not guaranteed (compression budget) — read the actual response header.

**The integration default is tier 0** (raw standard JSON-RPC): `eth_getLogs`
is guaranteed to include `transactionHash`/`blockNumber` — needed for the journal
txid; the Transfer event is decoded locally (topics/data). Tier 2 collapses logs
and can drop fields — use `--tier 2` only after a live check of the response shape.
Normalization understands both shapes (raw and decoded `args`).

Amounts in the response are raw base units; `valueDecimal` applies the token
decimals (unit arithmetic only, not business logic). Rates and taxes are computed
by the accounting server.

## How to turn facts into journal rows

An incoming USDT transfer to your address is a completed exchange withdrawal.
Record it with `nalog add journal` (root SKILL.md, section 5): `type:"transfer"`
FROM the exchange TO the wallet, `quantity` = `valueDecimal` (as a string),
`txid` = `txHash`. Operation date: take `completed_at` of the withdrawal from
the exchange integration (Bybit/SafeTrade) — transfer rows carry `blockNumber`,
not a timestamp; if needed, a block date can be read from an explorer. Before
writing — `nalog balances` and `nalog periods` (do not touch a closed period).

## Errors

- `-32000 Unauthorized / API key` → exit 3: key is wrong or missing.
- HTTP 429 → exit 4, the CLI honors `Retry-After`.
- `-32602` invalid params → exit 2; `-32601` method not supported → exit 6.
- No geo-block was observed: probes reached the endpoint (the error was auth,
  not geo-403). Host traffic goes through a tunnel — egress is stable.

## Code and tests

`ankr.ts` — transport: method allowlist, TORPC negotiation, Transfer/hex/decimals
decoding, block chunking. `ankr.test.mjs` — tests (mocks, no network).
No business logic.
