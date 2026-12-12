---
name: nalog-miner-skill
description: >-
  Mining accounting in Crypto Accounting (https://nalogminer.ru): mining payouts
  and fiat withdrawals, electricity meter readings. Use when the human says they
  mined, withdrew to rubles, or wants meter readings recorded. Exchange and service integrations live in integrations/ (section 9).
api_version: "2.20.0"
repository: https://github.com/GRinvest/nalog-miner-skill
---

# Crypto Accounting — agent skill

Work through the `nalog` CLI from this repository. **Do not write your own HTTP
client and do not use curl**: idempotency, retries after failure, and exit codes
are already implemented. A custom wrapper risks recording the same deal twice.

## TL;DR — five commands cover almost everything

```bash
nalog doctor                       # key, contract version, subscription, closed periods
nalog list journal --query year=2026 --query month=12
nalog add journal --json '{"opDate":"…","type":"mining",…}'   # or "type":"fiat"
nalog add power --json '{"meterId":1,"year":2026,"month":12,"readDate":"…","meterStart":"…","meterEnd":"…","miningKwh":"…"}'
nalog attach --meter 1 --year 2026 --month 12 --file display.png
```

`--dry-run` on any write shows the exact request without the network. Read
numbered fields with `nalog schema journal|power|tariff`.

**One row at a time**: `nalog get journal 42` reads a deal by id;
`nalog get power --meter 1 --year 2026 --month 12` reads one meter month.

**Server errors carry a stable `code`** next to the human text — branch on it, not on
the Russian wording: `ERR_ASSET_UNKNOWN`, `ERR_BAD_CONTENT_TYPE`,
`ERR_ATTACHMENTS_FIAT_ONLY`, `ERR_TYPE_NOT_SUPPORTED`, `ERR_PERIOD_CLOSED`,
`ERR_NOT_FOUND`, `ERR_RATE_LIMIT`, `ERR_BUSINESS_RULE`. The CLI prints it in the
`error.code` field, e.g. `{"error":{"message":"…","code":"ERR_ASSET_UNKNOWN","exit":2}}`.

**Most common rejections (exit 6, before the network):**
- `mining` without `rateUsdt` — the coin price in USDT on the date is required;
- `fiat` without `assetId`, `fromServiceId`, `toBankId` or `rubReceived` — all four are required;
  the rubles must be the amount actually received;
- `power` without all four readings — an all-empty body would delete the month;
- any query param the endpoint does not accept (`/wallets` takes only `limit`, `offset`).

## 1. Install (once)

Do not install from git through npm: npm 11 exits 0 and prints "added 1 package", but
leaves a dangling binary (verified). Use the clone — `dist/` is committed, so no build
is needed:

```bash
curl -fsSL https://raw.githubusercontent.com/GRinvest/nalog-miner-skill/main/scripts/install.sh | bash
```

or manually:

```bash
git clone --depth 1 https://github.com/GRinvest/nalog-miner-skill.git /opt/nalog-miner-skill
chmod +x /opt/nalog-miner-skill/dist/src/cli.js
ln -sf /opt/nalog-miner-skill/dist/src/cli.js /usr/local/bin/nalog
nalog version                                # {"package":"<package.json>","api":"2.1.0"}
```

Verify before anything else: `readlink -f "$(command -v nalog)"` must print an existing
`dist/src/cli.js`. If `nalog: not found`, the install failed — repeat the steps above,
do not continue. A dangling `/usr/bin/nalog` can shadow the working binary; find it
with `which -a nalog` and remove it. A network/DNS error on clone is transient (retry
once); a build or symlink error is not.

The printed package number is `package.json`. A newer number is not a stale install.
`doctor` compares the API contract (`api`), not the package number. If `doctor` says
the API does not match, update the repository. Do not "upgrade" only because the
package number differs from an example.

`nalog schema journal` prints the journal fields with required-by-type, matching the
local dry-run checks.

In a workspace harness (OpenClaw and similar), `nalog skill install --workspace <path>`
copies this tree into `<path>/skills/nalog-miner-skill` and prints the check commands.

`nalog add journal --preview` returns the saved row in `row` (server-filled `rateCbr`
and computed amounts), so no follow-up `get` is needed. It reads the row back, so it
**needs a real write**; with `--dry-run` you get only the request envelope plus a
`previewNote` saying so.

`attach` takes the same positional id as the other resource commands —
`nalog attach journal 210 --file receipt.pdf` and
`nalog attach meter 3 --year 2026 --month 12 --file display.png` — as well as the
`--journal` / `--meter` flags. `nalog skill update --dir <path>` refreshes an existing copy in place — `SKILL.md`,
`api/`, `integrations/`, `install/`, `README.md`, `CHANGELOG.md` — and reports
`changed` / `unchanged` file lists. Run it after a package upgrade instead of copying
files by hand; `skill check` prints it in `next` whenever it finds drift.

## 2. Key and readiness

The **human** creates the key: cabinet → Settings → API. Shape: `cb_live_…`.
Never invent a key. If there is no key, ask the human to create one and pass it.

```bash
printf '%s' "$KEY" | nalog key set     # ~/.config/nalog/keys.json (nalog section), mode 600
nalog doctor                           # key, API version, subscription, closed periods
```

`doctor` compares the skill contract version with the server. If it says "update
the skill", update the repository and retry; do not work against a stale contract.

The key lives outside the repository. Do not put it in project files, command
arguments (visible in `ps` and shell history), or logs. Alternative: `NALOG_API_KEY`.

**Every key for every service lives in one file** `~/.config/nalog/keys.json` (600),
one section per service (`nalog`, `bybit`, …). `nalog keys` lists configured
services without printing key values.

## 3. How to read a result

- `stdout` — JSON: success is the server response; `--dry-run` is what would have been sent.
- `stderr` — `{"error":{"message":"…","status":422,"exit":2}}`.
- Branch **on the exit code**, not on the message text:

| Code | Meaning | What to do |
|---|---|---|
| 0 | success | continue |
| 2 | data / business rule (422, 404, 409) | read `message` — the rule text (often Russian, from the server); fix the data or ask the human |
| 3 | key (401, 403) | key is wrong, revoked, or read-only — ask the human |
| 4 | rate limit (429) | wait; the CLI already honors `Retry-After` |
| 5 | **outcome unknown** (network/5xx) | only `nalog retry` — do NOT repeat `add` |
| 6 | usage error | fix the command/body; nothing was sent |

Code 5 is special: the request may have reached the server. `nalog retry` repeats
it with the same `Idempotency-Key`, so it cannot create a duplicate deal. A new
`add` would create a new row.

## 4. Domain rules

Verified by live API calls, not from docs:

1. **Amounts and quantities are strings**: `"32.5"`, not `32.5`. Money is rubles. The CLI rejects a number before sending.
2. **Dates** — `YYYY-MM-DD`.
3. **Only two operation types exist: `mining` and `fiat`.** Swap and transfer were removed: they create no taxable base and only confuse the books. Wallet balances are not tracked — a withdrawal is not tied to the amount on the wallet, and "not enough asset" is not a thing any more.
4. **`txid` is required for `mining`** — the payout txid, it goes into the tax report. There is no `transfer` and no `swap` any more.
5. **Mining**: `rateUsdt` (coin price in USDT on the date) is **required** — a body without it is rejected locally with exit 6. `rateCbr` is **accepted but ignored**: the server always writes the official CBR USD/RUB rate for `opDate`, so a value you send changes nothing and nothing breaks. Do not compute a rate and do not call cbr.ru; `nalog cbr-rate YYYY-MM-DD` only previews it. Sending `rateCbr` is harmless (that keeps `get → put` working), relying on it is not.
6. **Fiat withdrawal** (`type: "fiat"`): `rubReceived` is the amount **actually received** in rubles (from the bank statement) — required. `fromServiceId` is where it came from, `toBankId` from `nalog list banks`. **The CBR rate is not needed here** and `rateUsdt` is optional: the rubles are already known, so nothing is converted. In the API a fiat row returns `rateUsdt`, `rateCbr` and `txid` as `null` (not `0`/`""`) — they are not applicable; take the ruble amount from `rubReceived`.
7. **A closed period cannot be changed**: `nalog periods` → `boundary` (`year*100+month`). The server rejects rows in that period and earlier. Only the human opens a period in the cabinet.
8. **Delete only when the human explicitly asks.** The CLI requires `--yes`. Deleting a row is no longer blocked by other entries. `nalog delete power --meter ID --year Y --month M --yes` clears a meter month (an alias for the empty readings body).
9. **`update` replaces the whole row, it is not a patch.** To fix one field, run `nalog get journal ID` first and resend every field. A partial body is rejected with a message that says exactly this.
10. **Tax reports and settings** are done by the human in the cabinet — the agent does not touch them.

## 5. Data entry pipeline (end to end)

Principle: **every crypto figure comes only from exchange APIs and the blockchain.**
Its directories (assets, pools, services, wallets, banks, meters, tariff grids) and the
rules already accepted in it come only from the accounting itself — memory of previous
sessions is not a source. Anything the accounting does not know is a question to the
human. Every assumption goes into the report.

One exception, state it plainly: **electricity readings and tariff grids do not come from
an exchange.** The readings sit on the physical meter, the grid is on the energy
supplier's site. Ask the human; never invent a number or a rate.

### Step 0 — read the current state (always, before any question)

```bash
nalog doctor                          # keys, API version, subscription, closed-period boundary
nalog periods                         # closed periods
nalog list assets                     # id + ticker
nalog list pools
nalog list services                   # exchanges, wallets
nalog list wallets                    # id + address + asset + service
nalog list banks
nalog list equipment                                # mining devices (FNS equipment block), read-only
nalog list meters                     # meter id + name + number
nalog tariffs                         # grid in force (also caches it for --dry-run)
nalog list power --query year=<current>
nalog list journal --query year=<current> --limit 200   # the main source of rules
```

Derive the already accepted links from the journal **by actual fields**, not by memory:
`assetId → fromPoolId` (asset → pool), `assetId → toServiceId` (where the deposit goes),
`assetId/service → toWalletId`, `fromServiceId → toBankId`, plus the last `opDate` per
asset and the typical comments. Those links are the "profile": it is not stored anywhere
separately and is never invented.

A closed period cannot be written to. That is known right after step 0, not after the
human has dictated everything.

### Step 1 — parse the request

- **Period**: if named, use it; "today" means from 00:00 to now in the human's timezone;
  if not named, from (last journal date + 1) to today.
- **Type**: mining / fiat / both. If the history has both flows, both by default.
- **Sources**: take them from the history and check each one for movement in the period.
  Verify, do not assume.

### Step 2 — what is missing

Compare what the exchanges and the blockchain returned against the directories and the
history from step 0. Find exactly the deficit:

- an asset missing from `nalog list assets`;
- a service, wallet or bank missing from the directories;
- an asset with no asset→pool or asset→service link in the history;
- a gateway service with no rule for converting to rubles;
- an electricity grid missing for that month;
- meter readings missing for a month that has mining;
- a row that would fall into a closed period.

Everything else — take from the accounting silently.

### Step 3 — questions

Only the deficit from step 2. One screen, at most five items, each with a ready answer in
brackets so the human can simply reply "yes".

Ask:
- a new asset / wallet / exchange / pool — what it is and where it belongs;
- no history for an asset — which pool and which service/wallet to write to;
- a deposit exists but no sale — which rate to use (suggest: exchange daily close minus fee);
- "deposit ≠ expected row" — skip it or is it intended;
- whether to include dust (no by default);
- if an entity is missing and the CLI cannot create it — say so and ask the human to add
  it; never substitute someone else's id.

Never ask: amount, date, fee, txid, or the CBR rate. The CBR rate is server-filled and the
rest comes from the exchange API. Never re-ask what is already in the directories and the
history. **No deficit → zero questions, straight to the data.**

### Step 4 — collect the facts

Per source separately:
- **Exchange**: deposits, trades, withdrawals, fees.
- **Blockchain**: incoming transfers to the gateway wallet.
- **Journal**: rows that already exist for the period (for step 6).

**A deposit of an asset to its own service is a mining payout of that asset** — that is
the accepted link from the history (`assetId → toServiceId`). Amounts are the ones actually
received, minus the fee. **Transfers under 0.01 USDT are spam**: drop them and say so in
the report. Do not drag dust into the tax books.

Electricity: readings from the meter, tariff grid from the supplier — human input only.

### Step 5 — price resolver (strict order)

**Mining — USDT per unit:**
1. your own sale on the deposit day — `fact USDT / quantity`, minus the fee;
2. no sale — the exchange daily close × (1 − fee);
3. no market and no trades at all — the nearest public trade **after** the deposit, and
   this is always named in the report as an assumption.

**Fiat — rubles:**
- preferred: the rubles **actually received** on the bank statement → `rubReceived`;
- if there is no statement: received USDT × the CBR rate on the day the rubles arrived;
- a weekend or a holiday uses the rate in force that day (the CBR publishes the previous
  business day's rate), and say which date the rate belongs to.

Mining `rateUsdt` is required in the request. `rateCbr` is never sent — the server writes
the official rate itself.

### Step 6 — de-duplication

Before writing, take the `txid`s already in the journal for the period and subtract them
from what you found. A matching `txid` means the row exists: skip it silently, no error.
A duplicate in the tax books costs more than a check.

### Step 7 — confirmation gate

**No write happens without confirmation — not one row, not a whole month.**

Every write (`POST`, `PUT`, `DELETE`) runs in two phases:
- **A. show the exact row(s) before writing** — date, type, coin, quantity, rate, source,
  destination, sender address, equipment, algorithm, watcher; plus the "decided myself"
  block with every assumption. Nothing is sent yet.
- **B. after an explicit yes** — write.

The order is fixed: first the report, then the person's yes, only then the call. Applies
to a single correction, a single day and a whole month alike — there is no size at which
asking becomes optional. A row that was already shown and confirmed does not need a second
confirmation, but any field changed after the yes does.

Do not treat silence, an earlier "yes" to a different row, or approval of a different task
as confirmation for this one.

### Step 8 — write

`nalog schema journal` → build the payload → check the required fields → write. The check
is cheap: `nalog add journal --json '…' --preview`.

Required fields:
- **mining**: `opDate`, `type`, `assetId`, `quantity`, `txid`, `rateUsdt`, plus
  `fromPoolId`, `toServiceId`, `toWalletId`, plus **`fromAddress`, `equipmentIds`,
  `algorithmId` and `watcherUrl`/`watcherAbsent`**.

  **The server now refuses a mining row without them** (exit 2, 422), so they are
  not a nicety: a row without them is incomplete for the FNS report and the books
  cannot split the hours of the month by coin. `--dry-run` lists all missing ones
  at once. **Never skip them silently** — ask the human (they fit into the five
  questions of step 3) and fill them in:
  - `fromAddress` — the pool address the payout came from (`АдрИдентифПул`); take it
    from the pool card (`nalog list pools`) by the receiving coin, or add the address
    to the pool first. It is required for **every** mining row: in a solo payout it
    is the address that issued the blocks (`000…`);
  - `equipmentIds` — which rigs produced this payout, an array of ids from
    `nalog list equipment`; a payout is usually earned by several rigs;
  - `algorithmId` — the algorithm of the deal; when the mined coin has exactly one
    algorithm the server fills it itself, when it has none the row is refused
    ("У монеты добычи не задан алгоритм") — fix the coin card first;
  - `watcherUrl` (public worker stats page) or `watcherAbsent: true` (the pool has no
    such page) — one of the two, never neither; both empty is the same as a missing
    field.
- **fiat**: `opDate`, `type`, `assetId`, `rubReceived`, `fromServiceId`, `toBankId`.
  `fromWalletId` is required only when `fromServiceId` is a **wallet** service; for an
  exchange it must be omitted (the server answers "Кошелёк должен относиться к выбранным
  сервису и активу" otherwise). `rateUsdt` is optional;
- `rateCbr` is filled by the server — never send it.

All ids come from the step 0 directories, never from memory.

### Step 9 — verification

- Re-read the row by id (`nalog get journal ID`) and compare date, quantity, rate or amount.
- Reconcile both sides: total deposits ≈ total mining rows (dust excluded); incoming
  transfers to the gateway wallet ≈ total fiat rows. A mismatch means a missed row — look
  for it, do not "write it off".

### Step 10 — report

- Totals as a table: asset / quantity / USDT; fiat: rows / rubles.
- A separate "decided myself" block: every assumption and what to confirm.
- Price, pool and service assumptions go on top.

### Step 11 — known API traps

- `fiat` with a **wallet** service and no `fromWalletId` → `ERR_BUSINESS_RULE`,
  «Кошелёк должен относиться к выбранным сервису и активу», exit 2. The problem is the
  missing field, not the data. For an exchange service the field must be absent.
- `nalog list journal --query fromPoolId=8` → exit 6: the filter is not supported. Verify by
  re-reading rows by id.
- `nalog safetrade trades` over a wide range → 500 `server.internal_error`; over a narrow
  window → 0 rows (reported, not reproduced here). Walk in small windows or cache prices
  per day.
- Public SafeTrade trades, deep pagination (page 101) → HTTP 500 (reported).
- Raw Ankr Advanced API (`ankr_getTokenTransfers`): `fromTimestamp` takes integer Unix
  seconds only; an ISO string or another numeric form is rejected with `-32602`. The
  `nalog ankr` commands use `eth_getLogs` with block ranges and are not affected.
- `exit 2` is validation or a business rule, not the network. Retrying is pointless.

### Equipment (FNS equipment block, stage 1)

`nalog list equipment` reads the device catalog: one card per physical unit with
`name`, `kind`, `brand`, `model`, `powerW`, `serial`, `locationId`, `note`,
`createdOn`, `archivedOn`. `locationId` is an id from `nalog list locations`; a
location change takes effect from the next month.

`kind` is one of `asic`, `gpu_rig` (rig with more than one card), `pc_gpu`
(desktop with a single card), `pc_cpu` (desktop without a card, CPU mining),
`other`.

For the GPU kinds (`gpu_rig`, `pc_gpu`) `brand` is a list — Nvidia, AMD, Intel,
Другое — and `model` comes from a per-vendor base (Nvidia GTX 10xx / RTX 16xx
to 50xx and CMP, AMD RX/Vega, Intel Arc). For every other kind `brand` and
`model` are free text. The base is a cabinet convenience only: the API stores
whatever string is sent.

`serial` is mandatory and unique per account: the FNS report always requires a
factory number. If a device has none, use the motherboard serial or your own
marking such as `RIG-001`. `name` is unique case-insensitively. `powerW` must be
a positive integer in watts, not kilowatts.

Hours are never sent and never stored: the server derives them from meter
readings — `nalog get equipment-month --year Y --month M` (see the equipment
page). Field reference: `nalog schema equipment`, `nalog schema locations`.

Create / edit / archive / restore / delete live in the cabinet
(Settings → Dictionaries → Equipment); the API exposes them as
`POST /equipment`, `PUT|DELETE /equipment/{id}`, `POST /equipment/{id}/archive`
and `/restore` if an agent must write.

Archived devices are never deleted: they must stay for past FNS reports.
Deletion is allowed only while the device has no usage — stage 2 adds hours,
stage 3 adds "already in a filed report".

### Equipment hours (FNS equipment block, stage 2)

Hours are never stored and never entered by hand — they are derived from meter readings:

- a location groups meters and equipment; a meter takes its address from its location;
- equipment carries `locationId`; the binding is versioned by month, so a location change
  applies from the next month and past months keep the old location;
- `GET /equipment/month?year=Y&month=M` returns, per location: miner kWh, total watts,
  hours (decimal), `hoursInt` (1..744 for the report) and `hoursOutOfRange`, plus per-device
  kWh split proportionally to watts. All devices of one location share the same hours;
- warnings name the location: kWh but no equipment, equipment but no kWh, hours out of
  1..744, equipment with no location;
- `nalog list locations`; `nalog list equipment` for the catalogue.

Do not derive the FNS `ОбъемЭнерг` from `power_w × hours`: it is the mining kWh of the meters.

### Coin algorithms and the algorithm of a deal (contract 2.12.0)

An algorithm is its own catalogue (`nalog list algorithms`), not a field of
equipment: one card gives the same hashrate for every coin on the same
algorithm. Hashrate lives on a preset "equipment x algorithm".

A coin carries a **list** of algorithms (`algorithmIds`), because one coin can
be mined on several algorithms and one algorithm hosts several coins.

- `forMining: true` requires at least one algorithm: without it the equipment
  hashrate cannot be matched and the FNS hours cannot be split. The server
  refuses with a plain message.
- A coin used only for withdrawal (`forFiat: true, forMining: false`) needs no
  algorithm at all.
- Editing a coin replaces the whole list, so send every id you want kept.

A deal may name `algorithmId` — the algorithm this payout was mined on. Send it
only when the coin has more than one algorithm; `null` means "the single
algorithm of the coin". Hours are split by the **mining** coin of the deal, and
the same coin on two algorithms produces two separate records with their own
hashrate.

### Pools carry coins with an algorithm (contract 2.13.0)

A pool lists what it pays, as pairs `{assetId, algorithmId}` in `assets`. The
order matters to the person, not to the server: they pick an algorithm first,
then a coin — the coin dropdown shows only coins that list that algorithm.
`nalog list pools` returns the pairs back.

- `assets` omitted on update keeps the stored list; `[]` clears it. Same rule as
  `algorithmIds` and `locationId` — send the field only when you mean to change it.
- A pair is unique per pool: the same coin on the same algorithm cannot be added
  twice, the same coin on two algorithms can.

A wallet may point at a pool with `poolId` (`null` for an exchange wallet).
Omitted on update keeps the current pool. The wallet's coin still comes from
`assetId`; the pool only says where it was opened. There is **no** pool/solo
split any more (contract 2.20.0): a solo miner creates a pool named "solo", so
`fromPoolId` is required on every mining deal and `Wallet.kind` is gone.

## Prohibitions

- Do not take data from past sessions' memory.
- Do not keep a "profile" separately — read the directories and the journal.
- Do not write into a closed period.
- Do not write before checking against the schema.
- Do not substitute a rate, pool or service silently — only through the report.
- Do not substitute someone else's id when the entity is missing from the directories.
- Do not mix pools between assets.
- Do not drag dust into the tax books.
- Do not ask more than five questions, and do not ask what the accounting already knows.

## 6. Scenarios

### "Mined 32 PEARL to an exchange"

```bash
nalog list assets      # find the coin: ticker + network → assetId
nalog list pools       # pool → fromPoolId, and its payout addresses by coin
nalog list services    # exchange/wallet → toServiceId
nalog list wallets     # wallet of that service and asset → toWalletId
nalog list equipment   # rigs → equipmentIds
nalog cbr-rate 2026-12-01   # optional: preview of the official rate; not sent
nalog add journal --json '{
  "opDate":"2026-12-01","type":"mining",
  "assetId":1,"fromPoolId":1,"toServiceId":1,"toWalletId":1,
  "quantity":"32","rateUsdt":"1.92",
  "txid":"<payout txid>",
  "fromAddress":"<pool payout address (АдрИдентифПул)>",
  "equipmentIds":[1,2,3],
  "watcherAbsent":true
}'
```

**This example carries every required field — do not drop any of them.**
`fromAddress`, `equipmentIds` and `watcherUrl`/`watcherAbsent` are mandatory for
every mining row: the server refuses a row without them (exit 2). Ask the human for
them (they fit the five questions of step 3) instead of writing a partial row.
`algorithmId` may be omitted only when the mined coin has exactly one algorithm —
the server fills it in then, and refuses when the coin has none.

`toWalletId` comes from `nalog list wallets` (the wallet of that service and asset) —
never from `nalog balances`, where `walletId` can be `null` for an exchange.

`rateUsdt` is the coin price in USDT on the mining date: ask the human or take it from their words.
If the coin/pool/wallet is missing from the catalog, create it: `nalog add assets --json '{"ticker":"PEARL","fullName":"Pearl","network":"Mainnet"}'`.

### "Withdrew to rubles"

```bash
nalog list banks
nalog list equipment                                # mining devices (FNS equipment block), read-only
nalog add journal --json '{
  "opDate":"2026-12-01","type":"fiat","assetId":2,"quantity":"37.85",
  "rubReceived":"3155.86","fromServiceId":13,"toBankId":1
}'
```

`rubReceived` is exactly what landed on the card — read it from the bank app.
No CBR rate and no price conversion: the withdrawal is a fact, and the extra tax
compares it with the mining value at the end of the year.

### "Record meter readings"

```bash
nalog list meters
nalog list power --with-names        # adds meterName/meterNumber to each row
nalog add power --json '{
  "meterId":1,"year":2026,"month":11,"readDate":"2026-11-30",
  "meterStart":"1000","meterEnd":"1500","miningKwh":"480"
}'
```

An empty `items` list from `nalog list power` is normal: no readings yet, not a
failed integration.

All four readings — `readDate`, `meterStart`, `meterEnd`, `miningKwh` — are
required. **An all-empty body DELETES the month**, so the CLI refuses one unless
you pass `--empty --yes`; that is the only way to clear a month on purpose.
`meterEnd` must be `>= meterStart` and `miningKwh <= meterEnd - meterStart`
(checked locally, exit 6). `householdKwh` is computed by the server as `totalKwh - miningKwh` —
do not send it on `add`; the API rejects it as an unknown field. Numbers are accepted for the three readings and sent
as strings (`nalog schema power` shows the field table).

To clear a month, use `nalog delete power --meter ID --year Y --month M --yes` —
it reads as a delete and sends the empty-readings body the server treats as one.
The answer is `{ok, deleted}`: `deleted: false` means the month was already empty and
nothing was removed, so do not report a successful deletion to the human.

To fix a month, use `nalog update power` with the same key fields: PUT edits the
existing month instead of creating one. Attachments are not part of this body —
they are added and removed only with `nalog attach --meter …` /
`nalog attachment-delete`, so editing readings never touches the display photo.

Deleting a parent row (a journal entry, a power month) also deletes its
attachments — no orphans are left behind, and you do not have to remove them
first.

### "Set the electricity tariff grid"

A grid is a set of steps sharing one effective date (`validFrom`). A month is
priced once, on the sum of every meter's consumption, by the grid effective at
that month's end. Cost is computed when the month is read, so replacing a grid
recalculates every still-open month on read — there is no `recalc` command.

| Command | Method | What it does | Open month | Closed period |
|---|---|---|---|---|
| `nalog add tariff --from D` | POST | create a grid, or upsert if D already exists | allowed | refused |
| `nalog update tariff --from D` | PUT | overwrite the grid for D | allowed | refused |
| `nalog delete tariff --from D --yes` | DELETE | remove the whole grid | allowed | refused |

The response carries `usedInMonths: ["2026-11"]`, so you see that a grid already
prices a month before trying to delete it.

```bash
nalog tariffs                      # all grids; also caches them locally for --dry-run
nalog tariffs --date 2027-01-01    # grid effective at that date
nalog add tariff --from 2027-01-01 --file /tmp/grid.json      # same validFrom = upsert while open
nalog update tariff --from 2027-01-01 --file /tmp/grid.json   # PUT /tariffs/{validFrom}
nalog delete tariff --from 2027-01-01 --yes                  # allowed while open
```

Grid file: `{"validFrom":"2027-01-01","steps":[{"toKwh":"3900","price":"3.71"},{"toKwh":"6000","price":"7.07"},{"toKwh":null,"price":"9.48"}]}`.

Do not send `fromKwh`. The server sets it. The first step always starts at 0.
The next step starts at the previous ceiling plus 1: a ceiling of 3900 means
the next step starts at 3901. The same number is never both an end and a start.
The kWh on the ceiling stays in the earlier step, so the bill does not drop
that kilowatt-hour. An empty `toKwh` is only allowed on the last step.

Ceilings must strictly increase in the order given, and `null` may appear only once,
at the last position. The server rejects decreasing bounds and a `null` that is not
last; `--dry-run` checks the same rules locally and exits 6. A grid without an open
tail is accepted with a warning: volume above the last ceiling is priced at that
step's price, so state it explicitly.

The month result (`nalog call GET /power/month --query year=2026 --query month=11`)
carries `totalKwh`, `costRub`, `tariffValidFrom` and `byStep[]`. Tiers run on the
month sum, on the server. Kopecks use half-up rounding to 2 digits; the last band
absorbs the rounding drift so the band sum equals `costRub`.

`--dry-run` for `add/update power` stays offline: it prices the month from the
cached grids and marks the result `"source":"local-cache"`. After a real save the
CLI compares the server month cost and prints a `preview_mismatch` warning on
stderr if the local preview differed.

### "Attach a receipt to a fiat withdrawal" / "Photo of the meter display"

Attachments are real-world evidence: a receipt (PDF/scan/photo) on a fiat
withdrawal, and a display photo on a meter reading. Other deals have no attachments.

```bash
# save the chat file to a temp path, then:
nalog attach --journal 42 --file /tmp/receipt.pdf
nalog attach --meter 3 --year 2026 --month 12 --file /tmp/display.png
nalog attachments --journal 42
nalog attachment-file --id 7 --out /tmp/receipt.pdf
```

Limits: 5 files per record, 10 MB each; PDF, PNG, JPEG, WEBP, GIF, MP4, WEBM.
The server checks content by magic bytes. A closed period rejects attachments
(exit 2). Delete with `nalog attachment-delete --id 7 --yes`, only when the human asks.

## 7. Commands

```bash
nalog doctor | me | balances | periods
nalog cbr-rate 2026-12-01
nalog list journal --query type=mining --query year=2026 --limit 50
nalog list assets|pools|services|wallets|banks|meters|power
nalog list wallets --with-names      # adds ticker/network/serviceName
nalog list power --with-names        # adds meterName/meterNumber
nalog delete power --meter 1 --year 2026 --month 11 --yes   # clear a meter month
nalog get journal 42
nalog add journal --json '{…}'          # or --file draft.json, or JSON on stdin
nalog update journal 42 --json '{…}'
nalog delete journal 42 --yes
nalog archive 3 | nalog restore 3       # meter
nalog attach --journal 42 --file receipt.pdf
nalog attach --meter 3 --year 2026 --month 12 --file display.png
nalog attachments --journal 42
nalog attachment-file --id 7 --out receipt.pdf
nalog attachment-delete --id 7 --yes
nalog tariffs [--date 2026-12-01]       # tariff grid at date; no date = all grids + local cache
nalog add tariff --from 2027-01-01 --file grid.json
nalog update tariff --from 2027-01-01 --file grid.json   # PUT, open months only
nalog delete tariff --from 2027-01-01 --yes
nalog schema journal|power|tariff       # field tables
nalog pending | nalog retry             # unfinished request and its safe retry
nalog call GET /journal --query limit=5 # any contract path when no command fits
nalog add journal --json '{…}' --dry-run
nalog update journal 42 --json '{…}' --dry-run
nalog keys [--check] | nalog skill check [--dir PATH] | version | help
```

Flags: `--json` `--file` `--query k=v` `--limit` `--offset` `--idem KEY` `--dry-run` `--base-url URL` `--yes`
`--from` (tariff commands) `--date` (tariffs) `--direction/--blocks` (ankr) `--category/--coin/--withdraw-type` (bybit)
`--empty` (power: clear a month; requires `--yes`).
Attachments: `--journal ID` `--meter ID` `--year Y` `--month M` `--out PATH` `--name NAME`.

`Idempotency-Key` is generated automatically for every write. Pass `--idem` only
when you intentionally repeat the same request.

`--dry-run` prints the `idempotencyKey` it would send. Take it and repeat with
`--idem` when you need the exact same request replayed (a retry after exit 5):

```bash
nalog add journal --json '{…}' --dry-run        # prints idempotencyKey
nalog add journal --json '{…}' --idem <that-key> # same request, still one row
```

`--dry-run` works on `add` and `update`. It does not call the network, but it does
reject a journal body the server would reject for missing fields (exit 6): mining needs
`txid`, `rateUsdt`, pool and destination (the CBR rate is filled by the server, do not send it); fiat needs
`rubReceived` and a bank. Catalog checks still happen only on a real write (exit 2).

The local check cannot see `fromAddress`, `equipmentIds`, `algorithmId` and
`watcherUrl`/`watcherAbsent`: the server accepts a row without them. That is exactly
why the skill must ask for them — a saved row that passes the check can still be
useless for the report.

## 8. When something does not add up

1. `nalog doctor` — key, contract version, subscription, period boundary.
2. `nalog pending` — is there an unfinished write; if yes, `nalog retry`.
3. Exit 2 — read the rule text and fix the data; do not invent numbers.
4. Full contract: `api/openapi.json` (snapshot from production) and `GET /openapi.json`.

API limit: 120 requests per minute per key.

## 9. Service integrations (exchanges, pools, chains)

This skill describes ONLY the accounting app. Integrations are separate services,
each in `integrations/<service>/` with its own README. Do not add integration
content to this file and do not invent a client for a service — read its README.

Catalog and rules for adding one: [`integrations/README.md`](integrations/README.md).

| Service | What it does | README |
|---|---|---|
| Bybit | read-only: trade, deposit, and withdrawal history; key must have readOnly=1 (permission lists are visibility, not trade rights) | [`integrations/bybit/README.md`](integrations/bybit/README.md) |
| SafeTrade | read-only: trade, deposit, and withdrawal history; key with minimal permissions | [`integrations/safetrade/README.md`](integrations/safetrade/README.md) |
| Ankr RPC | chain, read-only: address balance, token transfers, and one transaction by txid with its Transfer logs decoded (BSC, USDT BEP20); needs an Ankr API key | [`integrations/ankr/README.md`](integrations/ankr/README.md) |
| Ourbit | read-only: spot trade history (only `trades` is enabled — `account`/`deposits`/`withdrawals` are implemented but dark, the key has no scope and Ourbit refuses changes, `700007`); signed GET (signature covers the whole query string) | [`integrations/ourbit/README.md`](integrations/ourbit/README.md) |

When the human says "pull history from Bybit" (or another service) — open that
integration README and follow it. Integration commands are the same CLI
(`nalog bybit …`). Keys for all services live in one file `~/.config/nalog/keys.json`
(one section per service, mode 600, outside the repo); `nalog keys` lists configured
services without printing key values.

### FNS codes (contract 2.19.1)

`nalog call GET /fns/status` — which FNS dictionaries are loaded (version from
the file header, row count, fetch date). The dictionaries are **shared by the
whole service**, not per cabinet: unlike the cabinet data, they are a public
fact, exactly like the CBR rate cache.

`nalog call POST /fns/refresh` — download current `KRVAL.TXT` and `KRALG.TXT`
from data.nalog.ru (server-side, browser User-Agent required — без него 403).

`nalog call POST /fns/suggest --json '{"ticker":"PEARL","fullName":"Pearl"}'` —
`nalog call GET /fns/assets` — the whole FNS currency dictionary (code, ticker, full name). Filter with `--query q=...`; this is what the picker dialog searches.
`nalog call GET /fns/algorithms` — same for algorithms. Both dictionaries are service-wide, not per cabinet.
candidate codes. Matching is **ranked**, not substring-first: exact ticker
(100) beats exact full name (90), which beats a substring hit (70/60), and the
best score wins — never the first row of the dictionary. Without this, `Bitcoin`
(BTC) resolves to `Bitcoin Cash` (BCH) because BTC's name is a substring of
BCH's and BCH comes first in the file. A coin may be `PEARL` locally and `PRL`
in the dictionary; that is why ticker and full name are both searched.
Suggestions are only suggestions; the person confirms.

`nalog call GET /fns/warnings` — mismatches between the cabinet cards and the
current dictionary: `code_conflict`, `official_analogue`, `code_changed`, `gone`.
Warnings never block saving and are computed on the fly, not stored.

`nalog call GET /fns/report-prep --query year=2026 --query month=11` — which
coins of the month are `ready` (official code), `unconfirmed` (own code) and
`missing` (no code — they will not reach the report until a code is set).

When adding a coin: `fnsAssetCode` is four digits, `fnsAssetSource` is `fns`
(from the dictionary) or `own` (a code that is not in the dictionary — the FNS
schema checks only "four digits", so such a code passes validation, but it is
marked unconfirmed). Omit the field on update to keep the current code; send
an empty string to clear it.

**The free code is issued by the system, never invented by the person.**
`GET /fns/assets` and `GET /fns/algorithms` return `nextFree` — the highest code
in the dictionary (and in this cabinet's own codes) plus one, e.g. `0163`.
The picker dialog opens with it prefilled and one button «Поставить 0163».
Rules the server enforces: an `own` code may **not** equal any dictionary code
(«Код 0063 уже есть в справочнике ФНС: BTC (Bitcoin)») and may not repeat
another own code of the same cabinet. So a person never collides with an
official coin by accident.

**Codes are monitored, not just stored.** `Asset.fnsAssetWarning` and
`Algorithm.fnsAlgorithmWarning` are computed on every read against the current
dictionary and surface in the settings table as `⚠ …`:
- no code on a mining coin — «Без кода ФНС — не попадёт в отчёт»;
- an own code that the FNS later assigned to a different coin — «Код 0063 теперь
  занят в справочнике ФНС: … — поставьте свободный, например 0163»;
- an official analogue appeared — «ФНС добавила вашу монету как PRL (код 0155)
  — замените свой код 0163 на официальный»;
- the code disappeared from the dictionary, or the official code changed.

**A withdrawal-only coin has no algorithms and no FNS code.** Algorithm exists
only to bind an equipment hashrate to a coin, and the FNS code is what the
report files as *mined*; a coin switched to `forMining: false` loses both. The
server clears them on save (`saveAssetCore`) — sending them over the API does
not bring them back. Do not try to set them for a withdrawal-only coin.

