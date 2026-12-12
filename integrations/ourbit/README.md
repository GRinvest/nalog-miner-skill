# Ourbit (api.ourbit.com) — read-only

Spot v3, Binance-compatible paths. The demo repo is
<https://github.com/ourbitdevelop/ourbit-api-demo> (Java: `SignatureInterceptor`,
`UserDataClient`); the authoritative list of paths and parameters lives there.

## What this integration does

| Command | Endpoint | Meaning |
|---|---|---|
| `nalog ourbit trades` | `GET /api/v3/myTrades` | spot trade history |
| `nalog ourbit deposits` | `GET /api/v3/capital/deposit/hisrec` | deposit history |
| `nalog ourbit withdrawals` | `GET /api/v3/capital/withdraw/history` | withdrawal history |
| `nalog ourbit account` | `GET /api/v3/account` | balances (probe) |
| `nalog ourbit doctor` | all four | per-endpoint probe |

There is no POST path in the module. `READ_PATHS` is a hard allowlist: any other
path is refused before the network is touched. This code cannot trade, withdraw
or transfer.

## Auth

Every request is a signed GET:

1. build the query string (`coin=…`, `symbol=…`, `startTime=…`, `limit=…`, …);
2. append `timestamp=<Unix ms>` to that string;
3. `signature = hex(HMAC-SHA256(secret, queryString))` — the **whole** string,
   timestamp included, in the exact order it is sent;
4. send `…?<queryString>&signature=<sig>` with header `X-OURBIT-APIKEY: <key>`.

Signing only the timestamp and appending other parameters afterwards yields
`700002 Signature for this request is not valid`.

## Error codes

| Code | HTTP | Meaning | Exit |
|---|---|---|---|
| `700002` | 400 | signature invalid (params added after signing, clock skew) | 3 |
| `700007` | 400 | the key has **no permission** for that endpoint | 3 |

`700007` is a key setting, not a code bug: enable the matching scope in the
Ourbit cabinet. `nalog ourbit doctor` reports which of the four endpoints the
current key can actually reach.

## Response shape

History endpoints answer with a **bare JSON array**, not `{code,msg,data}`.
Failures are `{code, msg}` with HTTP 400.

## Keys

```
echo '{"apiKey":"…","apiSecret":"…"}' | nalog ourbit key set
```

Keys are written to `~/.config/nalog/keys.json` (mode 600), section `ourbit`.
Environment variables `OURBIT_API_KEY` + `OURBIT_API_SECRET` take precedence.

## Limits

`limit` ≤ 100 per request in this module (paging by `page`, `maxPages` fuse 50).
`--from/--to` are `YYYY-MM-DD` and become `startTime/endTime` in Unix ms,
end of day inclusive.
