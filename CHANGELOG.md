## 1.9.44 — Ourbit: non-working calls are switched off, not left failing

- The current Ourbit key has no permission for `/api/v3/account`,
  `/api/v3/capital/deposit/hisrec` and `/api/v3/capital/withdraw/history`
  (every call answers `700007`), and Ourbit does not allow creating another key
  or changing the scopes of this one right now.
- Those three paths moved from `READ_PATHS` to the new `DISABLED_PATHS`
  (commented out, with the reason), so they are no longer probe targets.
- `nalog ourbit account | deposits | withdrawals` now refuse **before** the
  network with exit 6 and a message explaining the key scope and how to re-enable.
- `doctor` still reports them, marked `disabled: true` with the reason, so a
  missing capability cannot be mistaken for a network or code failure.
- Only `nalog ourbit trades` performs real reads. Signature, allowlist and
  read-only guarantees are unchanged.

## 1.9.43 — Ourbit integration (read-only)

- New provider `integrations/ourbit/`: spot v3 at `https://api.ourbit.com`.
  Signed GET only — `READ_PATHS` allowlist has four paths, so there is no way to
  place an order or withdraw from this code.
- `nalog ourbit trades | deposits | withdrawals | account | doctor`.
- Signature is HMAC-SHA256 over the **whole** query string including `timestamp`;
  signing only the timestamp returns `700002`.
- `doctor` probes each endpoint and reports which scopes the key actually has:
  Ourbit answers `700007 No permission to access the endpoint` per missing scope.
- Keys: `OURBIT_API_KEY` + `OURBIT_API_SECRET`, or `nalog ourbit key set`.

## 1.9.42 — Ankr: transaction by txid

- `nalog ankr tx <hash>` / `--hash 0x…`: `eth_getTransactionByHash` +
  `eth_getTransactionReceipt`, method allowlist extended with both (still read-only).
- Returns status, native value, gas used, fee in BNB/ETH, method selector, and
  every Transfer emitted by the transaction decoded with from/to/amount.
- `found:false` for an unknown hash — not an error.

## 1.9.41 — every write needs a confirmation, no size exception

Step 7 let a single day (1–3 rows) be written straight away, with only the
"decided myself" block afterwards. That is exactly backwards: the person learns
what will be written after it has been written. Replaced with one rule — the
exact row(s) are shown first, the write happens only after an explicit yes, and
the rule has no size at which asking becomes optional. Silence, an earlier yes
to a different row, or approval of a different task do not count as
confirmation for this one.

## 1.9.40 — the mining example now carries every required field

The "Mined 32 PEARL" scenario showed a payload with `opDate`, `type`, `assetId`,
`fromPoolId`, `toServiceId`, `toWalletId`, `quantity`, `rateUsdt`, `txid` — and
nothing else. Agents copy the example rather than the requirement list, so the
other agent prepared a row without `fromAddress`, `equipmentIds` and
`watcherUrl`/`watcherAbsent` and asked the human to confirm a row that the server
would then refuse. The example now includes all of them, with an explicit
"do not drop any of them" note.

## 1.9.38 — mining fields are mandatory, not optional

`fromAddress`, `equipmentIds`, and `watcherUrl`/`watcherAbsent` are now rejected
when missing on a mining deal. `--dry-run` reports all of them at once, so the
agent asks once instead of looping. A coin with a single algorithm fills
`algorithmId` itself; a coin with none is refused.

## 1.9.37 — mining fields that the schema calls optional are actually required

`fromAddress`, `equipmentIds`, `algorithmId` and `watcherUrl`/`watcherAbsent` are
optional in the JSON schema, so both the old skill and the local `--dry-run` check
accepted a mining row without them. Such a row is incomplete for the FNS report and
the month's hours cannot be split by coin. SKILL.md now tells the agent to ask for
them (they fit into the five questions of step 3) and never to leave them empty.

## 1.9.36 — SKILL.md and `schema` catch up with contracts 2.11–2.19

The contract snapshot was current, the documentation was not: an agent loading
the skill learned nothing about equipment hashrate presets, watcher links,
FNS codes, the withdrawal-only rule or the pool payout addresses.

- `schema` now covers `asset`, `algorithm`, `pool`, `wallet`,
  `equipment-algorithms`; `journal` gained `algorithmId`, `equipmentIds`,
  `fromAddress`, `watcherUrl`, `watcherAbsent`, and `fromPoolId` is no longer
  listed as always required (a solo wallet forbids it).
- SKILL.md: FNS section moved to 2.19.1, matching described as ranked scoring
  (the BTC/BCH fix), `nextFree` and the "the system issues the code" rule,
  per-card `fnsAssetWarning`/`fnsAlgorithmWarning`, and the rule that a
  withdrawal-only coin carries no algorithms and no FNS code.

## 1.9.35 — contract 2.19.1: free FNS code is suggested by the system

`GET /fns/assets` and `GET /fns/algorithms` now return `nextFree`: one above
the highest code in the FNS dictionary and in the account's own codes. A card's
own code may not repeat an official code or another own code of the cabinet.

## 1.9.34 — FNS code picker, contract 2.19.0

- `fnsAssetWarning` / `fnsAlgorithmWarning` on cards: missing code, own code colliding with an official one, own code with an official analogue, code gone, code changed.
- `GET /fns/assets` and `GET /fns/algorithms` expose the whole dictionary (with `q` filter) for the picker.

## 1.9.33 — contract 2.18.1: FNS code says which coin it belongs to

- `Asset.fnsAssetName` and `Algorithm.fnsAlgorithmName` are filled from the shared FNS dictionary, so a code is never a bare number.
- Catalog rows show flags, algorithms and the FNS code with its dictionary name.

## 1.9.32 — FNS dictionaries and coin/algorithm codes (2.18.0)

- `/fns/status`, `/fns/refresh`, `/fns/suggest`, `/fns/warnings`, `/fns/report-prep`.
- Dictionaries are service-wide (no user_id), stored in `fns_assets` and `fns_algorithms`.
- `Assets`/`Algorithm` carry `fnsAssetCode`/`fnsAssetSource` and `fnsAlgorithmCode`/`fnsAlgorithmSource`.
- Parser decodes both utf-8 and windows-1251; auto-match by ticker and full name.
## 1.9.29 — ledger contract 2.16.0: wallet no longer carries a default equipment list

- `Wallet` and `WalletDraft` lost `equipmentIds`. The list was never read by any
  calculation or form; the deal picks its equipment explicitly.
- Migration `0028_drop_wallet_equipment.sql` drops the now unused table.

## 1.9.28 — long addresses: shortened in the UI, limits raised to 1024

- The pool dialog renders payout addresses shortened with a middle ellipsis
  (`shortAddrMiddle`, 12 head + 8 tail) and keeps the full value in `title`,
  so a 1024-character address no longer stretches the modal.
- Address length limits raised from 200 to 1024: pool payout addresses,
  `journal.fromAddress`, and the wallet address. Previously longer values were
  silently truncated on save.
- Contract 2.15.0.

## 1.9.27 — pool payout addresses, contract 2.14.0

- `Pool.addresses` — payout addresses per coin: `{id, poolId, assetId, address, note, usedInDeals}`.
- `PoolDraft.addresses` takes `{assetId, address, note}`. Omitted on update keeps the list, `[]` clears it.
- An address already used in a deal (`journal.fromAddress`) cannot be removed — the server refuses and names it; the form shows it greyed as «занят».
- Contract snapshot regenerated to 2.14.0.

## 1.9.26 — pools carry coins with an algorithm, wallets point at a pool

- `Pool.assets` is a list of `{assetId, algorithmId}` pairs; omitted on update keeps the list, `[]` clears it.
- `Wallet.poolId` links a wallet to a pool (`null` for exchange and solo).
- Contract 2.13.0.

## 1.9.25 — coin algorithms as a list, algorithm on a deal (contract 2.12.0)

- `assets.algorithmIds` replaces the single `algorithmId`: one coin can be mined
  on several algorithms, one algorithm hosts several coins.
- An algorithm is required when `forMining` is true and unnecessary for
  withdrawal-only coins.
- `journal.algorithmId` names the algorithm of that payout; hours are split by
  the mining coin and the algorithm, so one coin on two algorithms gives two
  records with their own hashrate.

## 1.9.24 — hashrate preset applied to a whole model

`nalog add equipment-algorithms` accepts `applyToModel: true`: the preset is
written to every non-archived device with the same brand and model (case-
insensitive), in one request, with a single closed-period check across all of
them. A later call without the flag rewrites only that one device, so a single
card can still be overridden. Contract 2.11.0.

# Changelog

## 1.9.30 — solo mining needs no pool
`add journal` for `mining` no longer requires `fromPoolId`: a solo wallet mines
without a pool. If the field is present it must still be a real integer id.
## 1.9.21 — lockedMonths, contract 2.8.3

Equipment read model exposes `lockedMonths` — closed periods the device actually
took part in. While it is non-empty the cabinet disables `activeFrom` and says
why; the API refuses a backdated change into a closed period. `nalog schema
equipment` now lists the field. Equipment page stays quiet about missing
readings until the 27th of the current month (readings are entered 23–27).



## 1.9.20 — equipment `activeFrom`, contract 2.8.2

`nalog schema equipment` now lists `activeFrom` (the month a device starts counting; defaults to the current month). Contract snapshot 2.8.2: `Equipment.activeFrom` and `EquipmentDraft.activeFrom`; `createdOn` no longer means "counts from".

## 1.9.19 — schema equipment/locations, contract 2.8.1

`nalog schema equipment` and `nalog schema locations` list the fields with the
FNS-report note on each. SKILL.md equipment section now documents `locationId`
and `createdOn` instead of the removed free-text `location`, and says hours are
derived from meter readings. Contract 2.8.1: the `Equipment` schema returns
`locationId` and `createdOn` (it still documented `location`).

## 1.9.18 — locations and equipment hours (API 2.8.0)

Locations are a catalogue: name + address, archive/restore, delete refused while meters or
equipment reference them. A meter takes its address from its location; moving a meter that
already has readings is refused. Equipment gets `locationId`, versioned by month: a change
applies from the next month, past months keep the old location.

Hours are never stored. `GET /equipment/month?year&month` derives them from the location's
mining kWh and the passport watts of the devices active in that month; kWh are split
proportionally, rounding drift absorbed by the last device. All devices of a location show
the same hours — that is the consequence of proportional split. FNS wants an integer 1..744.

`nalog list locations` is available; the equipment page is at `/app/equipment`.


## 1.9.17 — equipment: FNS hints, five kinds, GPU brand/model base

Every field of the equipment card now says whether it lands in the FNS report.
Device kinds split into five: `asic`, `gpu_rig`, `pc_gpu`, `pc_cpu`, `other`.
For the GPU kinds brand and model are picked from a base (Nvidia 10xx–50xx +
CMP, AMD RX/Vega, Intel Arc) instead of typing them. Contract 2.6.0.

## 1.9.15 — pipeline steps 5-11: price resolver, dedup, gate, write, verify, traps

The pipeline section grew from six steps to eleven plus a prohibition list, so an agent
cannot invent a rate, a pool or a row:

- **Step 4** now states the accepted rule: a deposit of an asset to its own service **is**
  a mining payout of that asset (link from the history). Amounts are net of the fee, and
  transfers under 0.01 USDT are spam — dropped and named in the report.
- **Step 5 — price resolver, strict order.** Mining: own sale on the deposit day
  (USDT/quantity, minus fee) → exchange daily close × (1 − fee) → nearest public trade
  **after** the deposit, always reported as an assumption. Fiat: rubles actually received
  → else USDT × CBR rate on the day the rubles arrived, with the weekend/holiday rule.
- **Step 6 — de-duplication by `txid`**: a match means the row exists, skip silently.
  A duplicate in the tax books costs more than a check.
- **Step 7 — confirmation gate**: a multi-day period runs dry-run first ("N rows, totals,
  assumptions") and writes only after a yes; a single day may write at once but still
  reports "decided myself".
- **Step 8 — write** with the exact required fields per type, and the honest correction
  that `fromWalletId` is required for a **wallet** service and must be omitted for an
  exchange.
- **Step 9 — verification** with two-sided reconciliation: deposits ≈ mining rows
  (dust excluded), gateway inflows ≈ fiat rows. A mismatch means a missed row.
- **Step 10 — report** with totals and a separate "decided myself" block.
- **Step 11 — known API traps** (`fromWalletId` / exit 2, no `fromPoolId` filter, SafeTrade
  wide-range 500, deep pagination 500, Ankr timestamp format, exit 2 is not the network).
  Two of them could not be reproduced here and are marked as reported, not verified.
- **Prohibitions** list mirrors the domain rules so the pipeline cannot drift from them.


## 1.9.14 — end-to-end data entry pipeline in SKILL.md

A new section 5, «Data entry pipeline (end to end)», spells out how an agent fills the
books from exchange APIs and the blockchain instead of inventing numbers:

- **Step 0** — always read the current state first: `doctor`, `periods`, every directory,
  `tariffs`, `power`, and the journal for the year. The profile (asset→pool,
  asset→service, asset→wallet, gateway→bank) is derived from the journal by actual fields,
  never from earlier sessions' memory.
- **Step 1** — parse the request: period, type, sources; verify movement, do not assume.
- **Step 2** — the exact deficit only: missing asset/service/wallet, no history link, no
  conversion rule, missing tariff grid, missing readings, closed period.
- **Step 3** — at most five questions, each with a ready answer; never ask amount, date,
  fee, txid or the CBR rate; no deficit → no questions.
- **Step 4** — collect facts per source.
- **Step 5** — write: mining with `rateUsdt`/`txid` and never `rateCbr`; fiat with
  `rubReceived`; power with all four readings.
- **Step 6** — verify each row and report every assumption.

Adapted to the current model, and it states one honest exception: electricity readings and
tariff grids do not come from an exchange — they come from the meter and the supplier, so
the human supplies them. Sections 5-8 shifted to 6-9; the front-matter reference updated.


## 1.9.13 — fiat rows carry null rates, attach answers ok

1. **A fiat row returns `rateUsdt`, `rateCbr` and `txid` as `null`** instead of
   `"0"`/`"0"`/`""` (API 2.4.0). Zeros read as "the rate is zero", so an agent
   computing a ruble value from `rateCbr` got 0 for a withdrawal — although the
   rubles are in `rubReceived` and the rate means nothing there. `null` says
   "not applicable". Mining keeps its real `rateCbr`.
2. **`nalog attach` answers `{"ok": true, id, name, mime, size}`** — the same
   success marker every other mutation carries; it used to return the row fields
   without `ok`.
3. `get journal` 404 now carries `ERR_NOT_FOUND`, closing the last gap in codes.


## 1.9.12 — 404 on a meter month carries a code, symmetric add responses

1. **`get power` on a missing month returns `code: "ERR_NOT_FOUND"`.** It threw a
   bare `ApiError(404, …)` without a code, so an agent sorting by `code` saw a hole
   exactly where the codes were introduced; journal and attachments already returned
   `ERR_NOT_FOUND`.
2. **`add journal --preview` answers `{ok, id, row}`** — the same shape as
   `add power` (`{ok, preview}`), so an agent does not need two different parsers
   for the two `add` commands.
3. **`householdKwh` documented.** It is computed by the server as
   `totalKwh - miningKwh`; sending it on `add` is rejected as an unknown field.


## 1.9.11 — attach takes a positional id, --preview says it needs a real write

1. **`nalog attach journal 210 --file x.png`** works. Every other resource command
   takes the id positionally (`get journal 210`, `delete journal 210`), but `attach`
   only accepted `--journal 210`, so the learned pattern broke on attachments with a
   bare "need --journal ID". The positional form is now a synonym, for `attach` and
   `attachments`. Unknown positionals are rejected explicitly:
   `unexpected positional args: foo 210 — attach takes --journal ID …`.
2. **`--preview` together with `--dry-run` says what it can and cannot do.** The
   preview reads the saved row back, so it needs a real write; in a dry run there is
   no row and no server-filled `rateCbr`. Instead of silently returning the request
   envelope, the answer carries `previewNote` explaining exactly that.


## 1.9.10 — attachment-delete says deleted:false, add journal --preview

1. **`attachment-delete` on a missing attachment** answers `{ok: true, deleted: false}`
   instead of `ERR_NOT_FOUND` / 404 / exit 2. `delete journal` and `delete power`
   already behaved that way, so an agent following the "delete → check `deleted`"
   pattern no longer needs a second error path.
2. **`nalog add journal --preview`** returns the saved row as the server stored it
   (`row: {…}`, including the server-filled `rateCbr` and computed amounts) instead
   of just `{"id": N}`. `add power` already returned a preview; journal did not, so
   the agent had to `get` blindly to see what it had written.


## 1.9.9 — 400 is a usage error, glued --query rejected, deleted everywhere

1. **Server 400 now exits 6.** `nalog list power --query year=abc` used to come back
   as `exit 1`, which is outside the documented 0/2/3/4/5/6 set and read as an
   internal failure. A malformed request is a usage error: the mapping is 400 → 6.
2. **`--query "year=2026&month=12"` is rejected before the network.** The glued
   string was sent whole as the value of `year`, and the server answered
   "Некорректный параметр year" while `month` was the real culprit. The CLI now
   says `each --query takes ONE key=value; repeat the flag for more params`.
3. **`delete journal` and `attachment-delete` report `deleted`.** `delete power`
   already did; the other two answered a bare `{ok: true}`. A journal row that is
   already gone now answers `{ok: true, deleted: false}` instead of pretending it
   removed something.
4. **SKILL.md frequent-rejections list names `assetId` for fiat** — it was missing
   although the server requires it and answers `assetId is required`.


## 1.9.8 — server errors carry a stable code; journal lists all missing fields

1. **Machine-readable error codes (API 2.3.0).** Server errors used to carry only a
   Russian message, so an agent had to match prose to branch. Every error body now
   has `code` (`ERR_ASSET_UNKNOWN`, `ERR_BAD_CONTENT_TYPE`,
   `ERR_ATTACHMENTS_FIAT_ONLY`, `ERR_TYPE_NOT_SUPPORTED`, `ERR_PERIOD_CLOSED`,
   `ERR_NOT_FOUND`, `ERR_UNAUTHORIZED`, `ERR_FORBIDDEN`, `ERR_RATE_LIMIT`,
   `ERR_BAD_REQUEST`, `ERR_BODY_TOO_LARGE`, `ERR_BUSINESS_RULE`), and the CLI
   prints it as `error.code`. The human message is unchanged.
2. **`add journal` reports every missing field at once.** It used to fail on the
   first problem, so an agent fixing one field per round needed several attempts.
   Now one answer lists all of them: `journal body has 7 problems: quantity must be
   a string number greater than zero; mining requires rateUsdt …`.
3. **`skill update` field renamed** `upToDate` → `updatedThisRun` (true = something
   actually changed in this run), because the old name read as "the copy is behind".


## 1.9.7 — changed/unchanged in skill update, and the docs finally match

1. **`nalog skill update` reports what it actually did.** The answer now carries
   `changed` and `unchanged` file lists (plus `upToDate`), compared byte-for-byte
   before copying. Previously every run answered `ok: true` with a flat `copied`
   list, so an agent could not tell "nothing to do" from "rewrote 12 files".
2. **SKILL.md documents `skill update` and the `deleted` flag.** Both shipped in
   1.9.6 but were written only into this changelog — the exact mistake already
   reported on 1.9.3. SKILL.md is what the agent loads, so the changelog alone
   means the feature does not exist for it. Fixed at the source too: the install
   section now explains `skill update`, and the power section explains
   `delete power` returns `{ok, deleted}` where `false` means the month was
   already empty.


## 1.9.6 — a partial power body is not a delete, deleted flag, skill update

1. **`add power` no longer cries "would DELETE the month" for a partial body.**
   The scary text is now reserved for a truly empty body (`{meterId,year,month}`);
   a body with three readings and a missing `readDate` answers plainly:
   `missing required field: readDate (YYYY-MM-DD)`. Previously every missing
   reading produced the delete warning, and an agent read it as "I almost wiped
   the month".
2. **`delete power` reports whether anything was deleted.** The server answers
   `ok: true` for a month that never existed, which is indistinguishable from a
   real delete. The CLI now checks first and returns `{"ok":true,"deleted":false}`
   when the month was empty.
3. **`nalog skill update --dir PATH`** refreshes the docs in a working copy from
   the installed package (SKILL.md, integrations, api, install, README,
   CHANGELOG). `skill check` now prints `next: ["nalog skill update --dir …"]`
   when it finds problems, instead of leaving the manual copy as the only fix.


## 1.9.5 — get power, rateCbr documented as accepted-and-ignored

1. **`nalog get power --meter ID --year Y --month M`** — the `get X ID` pattern now
   works for both resources. Previously it exited 6 with "power has no get-by-id",
   which broke the habit on the second resource. Missing month → exit 2.
2. **`rateCbr` is documented as accepted but ignored.** Sending it in an
   `update` body returned 0 and changed nothing, while the docs said "do not send
   it" — the behaviour was undocumented. Now stated plainly: the server always
   writes the official rate, so a value you send is harmless but pointless. It is
   *not* rejected, so `get → put` round-trips keep working.
3. **TL;DR carries the common rejections**: mining without `rateUsdt`, fiat
   without `rubReceived`, power without all four readings, and unknown query
   params — the four that actually stop an agent before the network.


## 1.9.4 — update is a full replacement, dry-run previews delete, TL;DR

1. **`update journal` is not a patch, and now says so.** A partial body
   (`{"opDate","type","comment"}`) used to produce two different errors depending
   on which check fired first. Every rejection now carries the same text: it
   replaces the whole row, run `nalog get journal ID` and resend every field.
2. **`delete power --dry-run` no longer demands `--yes`.** A dry run deletes
   nothing, so it previews; `--yes` is required only on the real call.
3. **SKILL.md documents `--with-names` and `nalog delete power`** — they existed
   in the CLI since 1.9.3 but were only in this changelog, and the agent reads
   SKILL.md, not the changelog.
4. **SKILL.md opens with a TL;DR**: five commands cover almost every scenario
   (doctor → list → add journal → add power → attach).
5. `update` is spelled out as rule 9 in Domain rules; tax rules renumbered to 10.


## 1.9.3 — query validation, delete power, uniform list envelopes

1. **Unknown query params are rejected** (exit 6) instead of being silently
   dropped by the server: `list wallets --query serviceId=1` used to return every
   wallet with exit 0, `list power --query month=12` returned November. The CLI
   now reads accepted keys from the contract and names them in the error. Applies
   to `list` and `call`.
2. **`nalog delete power --meter ID --year Y --month M --yes`** — a readable way to
   clear a month; it POSTs the all-empty readings body the server treats as a
   delete. `add power --empty --yes` still works.
3. **`version` no longer prints `package`**: the field is `cliPackage`, next to
   `api`, so an agent does not read the CLI version as "the install is stale".
4. **`--with-names`** on `list wallets` / `list power` joins `ticker`, `network`,
   `serviceName` and `meterName`/`meterNumber`, so no manual joins are needed.
5. **Uniform list envelopes**: API 2.2.0 — every list returns
   `{items, total, limit, offset}`, including catalogs, banks, meters and power
   (they used to return only `items`), with `limit`/`offset` query params.
6. Docs: attachments are deleted with their parent row (no orphans); the tariff
   section is a command→method→effect table; `--idem` example taken from dry-run.
7. `get journal` output trims trailing zeros on quantities and rates (display
   only, request bodies unchanged).


## 1.9.2 — power: an empty body can no longer wipe a month

`POST/PUT /power` with all four readings omitted is the server's "clear the month"
signal. `--dry-run` used to accept `{meterId,year,month}` with exit 0, so an agent
that forgot `readDate/meterStart/meterEnd/miningKwh` saw a green preview and the
real write deleted the readings. The CLI now refuses that body (exit 6) unless you
pass `--empty --yes`, which is the only explicit way to clear a month.

Also checked locally, before any network call: `meterEnd >= meterStart`,
`0 <= miningKwh <= meterEnd - meterStart`, `readDate` and `opDate` are real
calendar dates (`2026-13-45` is rejected), and `schema power` no longer advertises
`files`/`empty`, which the contract never accepted — attachments go through
`nalog attach` only.

Version history that was missing from this file: **1.9.0** — only mining and fiat
withdrawal (swap/transfer removed, balances and FIFO gone); **1.9.1** — fiat takes
the actual `rubReceived`, no CBR rate. Contract went 2.0.0 then 2.1.0.


## 1.8.5 — The agent never sends the CBR rate

For `mining`, `rateCbr` is no longer required and must not be sent: the server
fills the official CBR USD/RUB rate for `opDate` itself. The skill no longer
rejects a mining draft without `rateCbr`, `schema journal` marks the field as
server-filled, and `SKILL.md` says the same. `nalog cbr-rate` is preview only.

## 1.8.4 — a saved tariff grid is fixable; strict monotonic order

1. **A saved grid is fixable while its months are open.** `POST /tariffs` with the same
   `validFrom` is an upsert for open months instead of 422, `PUT /tariffs/{validFrom}`
   overwrites the grid, and `DELETE /tariffs/{validFrom}` removes it — all three while the
   grid's months are open, recalculating every affected open month. A closed period still
   refuses. New CLI command: `nalog update tariff --from DATE --file grid.json` (PUT).
2. **Strict monotonicity on create.** Ceilings must strictly increase in the order given;
   `null` only once, at the last position. Previously `assignStepStarts` sorted first, so
   decreasing bounds and a mid-array `null` passed silently with EXIT=0. Now both are
   rejected; `--dry-run` checks it locally and exits 6.
3. **`usedInMonths` in POST/PUT response** — e.g. `["2026-11"]` — so an agent sees the grid
   already prices a month before attempting delete. A grid without an open tail gets a
   warning that volume above the last ceiling is priced at its price.

`api_version` 1.6.0. Tests 126 → 129.

## 1.8.3 — `nalog schema tariff`

`schema` is the one place an agent asks "what fields does this take". Tariffs were
missing from it: `nalog schema tariff` answered "use: nalog schema journal |
nalog schema power" with exit 6, so the grid shape had to be read out of SKILL.md.
Now it prints the grid: `validFrom`, `steps[{toKwh|null, price}]`, and an explicit
line that `fromKwh` must not be sent — the server sets 0 for the first step and
previous ceiling + 1 for the next. The hint also states the one-boundary rule and
that the month cost is tiers on the sum of all meters. +1 test (126).

## 1.8.2 — The person sets only the ceiling

The first step always starts at 0. The next step starts at the previous ceiling
plus 1: a ceiling of 3900 means the next step starts at 3901. Do not send
`fromKwh`. The same number is never both an end and a start. The kilowatt-hour
on the ceiling stays in the earlier step, so the bill does not drop it.

## 1.8.1 — Tariff steps are one boundary, billed on the month sum

A step that starts at the previous ceiling (`toKwh` 3900, next `fromKwh` 3900) is one
boundary, not two charges. Do not rewrite it to 3901: later `fromKwh` is not an input
to the walk, and a 1 kWh label gap does not change the bill. A gap larger than 1 kWh
is rejected. Cost is one walk of the month sum. Replacing a grid recalculates still-open
months; a closed period cannot be changed. There is no `recalc` command.

## 1.8.0 — Effective-dated tariff grids

Tariffs can now be set through the API and are versioned by an effective date.
`GET /tariffs[?date]` returns the grid at a date or all grids; `POST /tariffs`
creates a grid for a `validFrom`; `DELETE /tariffs/{validFrom}` removes an unused
one. A month is priced by the grid effective at its end, so a new grid from
January 1 never recalculates earlier months; a grid already used in a priced
month cannot be edited or deleted. `GET /power/month` returns `totalKwh`,
`costRub`, `tariffValidFrom` and the per-tier `byStep` breakdown computed on the
server. CLI: `nalog tariffs [--date]` (also caches grids locally),
`nalog add tariff --from DATE --file grid.json`, `nalog delete tariff --from DATE --yes`.
`--dry-run` for power stays offline and prints a local-cache preview; after a real
save a `preview_mismatch` warning is emitted if the server cost differs. API 1.4.0.

## 1.7.1 — `--help` works on write commands; executable bit for the shipped CLI

`nalog update power --help` (and any write command) now prints help instead of failing
with "request body required": `--help` is checked before the body is read.
`dist/src/cli.js` and `scripts/install.sh` are tracked as executable (100755), and the
build script applies `chmod +x` to the compiled CLI, so a fresh clone has a runnable
binary and `chmod +x` no longer shows up as a mode change that blocks `git pull`.

## 1.7.0 — power edits keep attachments; deletion names the blocking row

API 1.3.0 adds `PUT /power`. `nalog update power` edits an existing month instead
of creating one and keeps existing attachments when the body has no `files`
array — previously a repeated `add power` silently dropped the display photo.
Meter readings accept numbers and are stringified before sending. Deleting a
journal row that a later row depends on now returns the blocking id together
with the "delete newest-first" rule, instead of a generic balance message. The
electricity table sums start/end readings across meters instead of showing
dashes when several meters are selected.

## 1.6.5 — install without npm

`npm i -g github:...` is documented as broken: npm 11 exits 0 and prints
"added 1 package", but leaves a dangling symlink into a temporary clone that npm
deletes immediately (verified 2026-12-02). `scripts/install.sh` clones the repository,
uses the committed `dist/`, removes dangling `nalog` entries that shadow the install
via PATH order, and prints `nalog version`.

Docs (`install/openclaw.md`, `install/claude-code.md`, `install/universal.md`,
`SKILL.md`) rewritten around the clone path: mandatory `nalog version` plus
`readlink -f "$(command -v nalog)"` verification, PATH-trap cleanup, one retry for a
transient DNS error on clone, canonical `<workspace>/skills/nalog-miner-skill`
location, and the note that a running session does not reload the skill registry.

New commands: `nalog skill install --workspace PATH` copies the skill tree and prints
the checks; `nalog schema journal` prints field / type / required-by-operation-type
matching the local dry-run rules. `doctor` now reports configured exchange and
blockchain integrations and points at `nalog keys --check`. +2 tests.

## 1.6.4 — global install does not need TypeScript

`npm i -g github:…` does not install devDependencies, so `prepare` could not find
`typescript` and the package never installed. The repository now ships `dist/`.
`prepare` rebuilds only when TypeScript is present; otherwise it keeps the committed build.

- `nalog skill check --dir PATH` compares `SKILL.md` `api_version` with the CLI contract and, when a key is set, with the server. It also checks that `api/` and `integrations/` sit next to `SKILL.md`.
- `nalog keys --check` calls each configured service. Bybit must be `readOnly=1`.
- Install docs: agent id comes from `openclaw agents list --json`, not the workspace directory name. The skill goes in `<workspace>/skills/`. A failed global install must set `SRC` to the clone. A running session sees a new skill on the next turn; do not restart the gateway.
- The wallet rule no longer says every balance has a wallet id. `nalog balances` may return `walletId: null`; the journal id comes from `nalog list wallets`.

## 1.6.3 — install and dry-run match real use

- `prepare` / `build` call `node node_modules/typescript/bin/tsc`, not `tsc` on PATH. A broken global shim no longer fails the install. Install docs include the `--ignore-scripts` plus local `tsc` fallback.
- Install docs copy `SKILL.md`, `integrations/`, `api/` and `install/`, not only `SKILL.md`. Agent id is the workspace directory name; check with `openclaw skills list --agent "$AGENT" | grep nalog`.
- `nalog add/update journal` checks the fields the server requires before send, including `--dry-run` (exit 6): mining `txid` + both rates, transfer `txid`, fiat `rubReceived`. Catalog membership is still a server check (exit 2).
- `nalog list periods` says to use `nalog periods`.
- `SKILL.md` no longer pins a package version in the `nalog version` example. An empty `nalog list power` is a normal empty list.

## 1.6.2 — Bybit: readOnly=1 is enough

A Bybit Read-Only key still lists Contract, Spot, Wallet and similar scopes.
Those are visibility for orders and history, not trade rights. The CLI no longer
refuses a readOnly=1 key because those lists are non-empty. It still refuses
readOnly=0. The code allowlist stays 4 GET paths.

## 1.6.1 — agent-facing text is English

The skill name is `nalog-miner-skill` (it was `crypto-buhgalteria`). Everything an agent reads is English: `SKILL.md`, install guides, integration READMEs, CLI help, and error strings. The root `README.md` stays Russian for the human. The OpenAPI snapshot is unchanged: it is a mirror of the live API, and translating it would break the contract check.

## 1.6.0 — attachments: receipt on a fiat withdrawal, display photo on a meter reading

API contract 1.2.0 (snapshot refreshed from production, 25 paths). Attachments exist only on meter readings and ruble sales: evidence for the tax office and electricians.

- `nalog attach --journal ID --file receipt.pdf` / `--meter ID --year Y --month M --file display.png`: mime from the extension, 10 MB client limit, dataUrl built locally, Idempotency-Key generated.
- `nalog attachments --journal ID | --meter ID --year Y --month M` — list.
- `nalog attachment-file --id N --out path` — binary download (new `client.download`).
- `nalog attachment-delete --id N --yes`.
- SKILL.md: attach-receipt/photo scenario, api_version 1.2.0.
- 14 new tests (transport + CLI validation). Contract matches production.

## 1.5.1 — Ankr key set accepts an endpoint URL

The Ankr dashboard hands out an endpoint URL with the key embedded (`rpc.ankr.com/multichain/<key>`), not a bare key. `nalog ankr key set` accepts JSON `{apiKey}`, JSON `{endpoint}`, or a bare URL/key on stdin. The key is the last path segment; the same key works on per-chain paths `rpc.ankr.com/<chain>/<key>` (verified live: bsc chainId 56, balance and transfers). +2 tests.

## 1.5.0 — Ankr RPC integration: chain layer (read-only)

Added:

- `integrations/ankr/` — third integration: address balance (native and token), incoming/outgoing token transfers via the Transfer event (`eth_getLogs`), chainId and latest block. Focus: BSC, USDT BEP20 — what arrived at the wallet after an exchange withdrawal.
- **Ankr requires an API key** (public access is closed, `-32000 Unauthorized`); free key: https://www.ankr.com/rpc/. Endpoint `rpc.ankr.com/<chain>/<key>`.
- Read-only by structure: allowlist of 5 JSON-RPC methods (`eth_chainId`, `eth_blockNumber`, `eth_getBalance`, `eth_call`, `eth_getLogs`); no send-transaction methods; the wallet private key is not stored — an Ankr key is not a wallet key.
- TORPC negotiation (`Accept-Token-Tier` / `Token-Tier`); default tier 0 so raw logs keep `transactionHash`/`blockNumber` for the txid. Transfer is decoded locally (topics/data); normalization also understands decoded `args`. Tier 2 is experimental via `--tier`.
- Amounts: base units → `valueDecimal` using token decimals (USDT BSC = 18).
- `nalog ankr key set | doctor | balance | transfers`; `ankr` section in the shared `keys.json`, or `ANKR_API_KEY`.
- Block ranges: default last 10000, chunks of 5000, `--max-chunks` 20, `truncated`.
- 22 new unit tests (mocks). Accounting API contract unchanged: 1.1.0.

## 1.4.1 — dropped the SafeTrade swagger working copy

`integrations/safetrade/swagger.json` was removed: neither code, tests, nor gates read it. It was a development file, not part of the distribution. Operational contract facts live in the integration README; the full swagger is at its URL. `api/openapi.json` stays: the package reads it at runtime (body validation, types, drift gate). SafeTrade geo, verified live: Cloudflare cuts the public swagger path; private API endpoints with a key work directly.

## 1.4.0 — SafeTrade integration (read-only)

Added:

- `integrations/safetrade/` — second exchange integration, same rules: README, code, tests.
- SafeTrade transport (Peatio style): `X-Auth-Apikey` / `X-Auth-Nonce` / `X-Auth-Signature` = hex(HMAC-SHA256(secret, nonce + kid)). The nonce is single-use (replay protection): every attempt, including retries, gets a fresh strictly increasing nonce; window ±5 seconds from server time.
- Allowlist of 4 GET paths: `members/me`, `market/trades`, `account/deposits`, `account/withdraws`. No POST endpoints (orders, withdraws, cancel) in the code.
- SafeTrade has no key-permissions endpoint (unlike Bybit query-api). Read-only is structural (GET allowlist only); `doctor` checks the key via `members/me`. Ask for minimal permissions, an IP whitelist, and 2FA.
- `nalog safetrade key set | doctor | trades | deposits | withdrawals`.
- Page/limit pagination (a short batch is the end), `--max-pages` 50, `truncated`.
- `--from`/`--to` → `time_from`/`time_to` in Unix seconds (end of day inclusive).
- Keys: `safetrade` section in the shared `keys.json`; env `SAFETRADE_API_KEY` + `SAFETRADE_API_SECRET`.
- 18 new unit tests. Accounting API contract unchanged: 1.1.0.

## 1.3.0 — layout: integrations separate, keys in one file

Reason: the root skill describes only accounting; there will be hundreds of services, each in its own folder with its own README, and the skill only links to them. Keys for every service live in one file, not one file per service.

Changed:

- `integrations/<service>/` — one folder per integration: README, code, tests. Bybit moved from `src/integrations/` to `integrations/bybit/`.
- Root `SKILL.md` section 8 is links only; Bybit content moved to `integrations/bybit/README.md`.
- `integrations/README.md` — catalog, how to add one, shared key storage.
- **One key file** `~/.config/nalog/keys.json` (600), one section per service (`nalog`, `bybit`, …). Legacy `api.key` / `bybit.json` are a fallback and are absorbed into keys.json on write.
- `nalog keys` — which services are configured (no key values).
- Build: `dist/src/` + `dist/integrations/`, bin `dist/src/cli.js`.
- Accounting API contract unchanged: 1.1.0.

## 1.2.0 — first exchange integration: Bybit (read-only)

Added:

- Bybit V5 transport: HMAC signature for GET, allowlist of 4 GET paths (`user/query-api`, `execution/list`, `asset/deposit/query-record`, `asset/withdraw/query-record`). No trade or withdraw endpoints in the code.
- `nalog bybit key set | doctor | trades | deposits | withdrawals`.
- **Key must be strictly read-only**: `doctor` and every data command check the key via `query-api` (`readOnly=1` and empty `permissions`); otherwise exit 3.
- Key outside the repo: `~/.config/nalog/bybit.json` (600) or `BYBIT_API_KEY` + `BYBIT_API_SECRET`.
- Cursor pagination (`--max-pages`, fuse of 50 pages, `truncated` in the response).
- Automatic range splitting for API limits: trades ≤7 days, deposits/withdrawals <30 days.
- `--category` (spot/linear/inverse/option), `--coin`, `--symbol`, `--base-coin`, `--withdraw-type` (0/1/2, default 2 = all), `--from`/`--to`.
- `rows` are raw Bybit records; the accounting server owns business logic.
- 21 new unit tests. 53 tests total.

Accounting API contract unchanged: `1.1.0` (see `api/CHANGELOG.md`).

## 1.1.0 — the skill became a package

Package `nalog-miner-skill` with the `nalog` CLI, replacing the `scripts/*.mjs` prototypes. The prototypes were not a package (no `package.json`), had no types, exit codes, or `--dry-run`, and `journal-entry.mjs` did not generate `Idempotency-Key` itself — duplicate protection was left to the agent.

Added:

- `nalog` — one CLI: `doctor`, `me`, `balances`, `periods`, `cbr-rate`, `list`, `get`, `add`, `update`, `delete`, `archive`, `restore`, `pending`, `retry`, `call`, `key set`, `version`, `help`.
- Idempotency: a key is generated for every write; when the outcome is unknown (network/5xx) the request is stored as `pending`, and `nalog retry` repeats it with the same key — no duplicate row.
- Exit codes: `0` success · `2` data/rule · `3` key · `4` rate limit · `5` outcome unknown · `6` usage error.
- `--dry-run`, `--idem`, `--query`, `--limit`, `--offset`, `--base-url`, `--yes`.
- Body validation against `api/openapi.json` **before send**: required fields, types (amounts as strings), enums, extra keys.
- `doctor`: key and its mode, contract version against the server, subscription, closed-period boundary.
- Key outside the repo: `~/.config/nalog/api.key` (600) via `nalog key set`, or `NALOG_API_KEY`.
- `scripts/check-contract.mjs` — snapshot drift gate against the live API.
- Types from the contract (`openapi-typescript`), 32 unit tests.
- `install/{openclaw,claude-code,universal}.md` install **the CLI and the skill**, not a single file.

Skill rules fixed (verified by live calls; the old docs were wrong):

- `toWalletId` is **always required**, including an exchange, and must belong to the chosen service and asset.
- `txid` is required for `mining` and `transfer`, and for a `swap` from a wallet.

Removed: `scripts/lib/client.mjs`, `scripts/cbr-rate.mjs`, `scripts/journal-entry.mjs`.

API contract: `1.1.0` (see `api/CHANGELOG.md`).

## 1.9.22 — FNS report data: sender address, coin flags, equipment hashrate (API 2.9.0)

- `journal.fromAddress` — адрес отправителя монет (`АдрИдентифПул`), только у добычи, необязателен.
- `assets.forMining` / `assets.forFiat` — независимые признаки: монета предлагается в форме кошелька и в форме вывода.
- `/equipment-assets` — привязка «устройство + монета» с хешрейтом в H/s.
- Часы устройства раскладываются по монетам пропорционально числу дней в журнале; сумма равна общим часам устройства.

## 1.9.23 — algorithms and equipment-algorithms resources, contract 2.10.0
- `algorithms` and `equipment-algorithms` resources replace `equipment-assets`.
- Hasrate is a property of "hardware x algorithm", not of a coin.
- `wallets` gained `kind` (pool/solo) and `equipmentIds`; journal rows gained `equipmentIds` and `miningAssetId`.
## 1.9.31 — watcher-link on a pool deal (contract 2.17.0)

A mining deal can carry a public watcher-link (pool worker statistics) or an explicit
«добыча без ссылки» flag. Fields `watcherUrl` / `watcherAbsent`, mutually exclusive.
