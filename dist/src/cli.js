#!/usr/bin/env node
/**
 * nalog — the only way an agent talks to the accounting app.
 *
 * stdout: JSON (success is the server response; dry-run is what would have been sent).
 * stderr: JSON {error:{message,status,exit}}.
 * Exit code: 0 success · 2 data/rule · 3 key · 4 rate limit · 5 outcome unknown · 6 usage error.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { checkTariffOrder, previewPower } from "./tariffs.js";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY_PREFIX, baseUrl, configDir, ensureConfigDir, keysFilePath, listConfiguredServices, readPending, resolveAnkrKey, resolveBybitCreds, resolveKey, resolveSafetradeCreds, saveAnkrKey, saveBybitCreds, saveKey, saveOurbitCreds, saveSafetradeCreds, resolveOurbitCreds, } from "./config.js";
import { ASSET_WINDOW_MS, TRADE_WINDOW_MS, assertCategory, assertReadOnly, assertWithdrawType, bybitGet, chunkWindows, fetchAllRows, parseDate, preflightReadOnly, } from "../integrations/bybit/bybit.js";
import { assertSide, assertWithdrawType as assertSafetradeType, fetchAllPages, safetradeGet, timeRange, } from "../integrations/safetrade/safetrade.js";
import { fetchAllPages as ourbitFetchAllPages, probeEndpoints, timeRange as ourbitTimeRange, } from "../integrations/ourbit/ourbit.js";
import { ankrCall, assertAddress, assertTxHash, extractAnkrKey, getBalance, getTransaction, getTransfers, hexToBigInt, DEFAULT_CHAIN, } from "../integrations/ankr/ankr.js";
import { apiVersion, assertJournalRules, assertMethod, parseId, resourceNames, validateDraft, assertPowerRules, assertQuery, } from "./contract.js";
import { createClient } from "./client.js";
import { ApiError, EXIT, UnknownOutcomeError, UsageError } from "./errors.js";
function parseArgs(argv) {
    const positional = [];
    const flags = new Map();
    const query = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === undefined)
            continue;
        if (a.startsWith("--")) {
            const name = a.slice(2);
            const next = argv[i + 1];
            const value = next !== undefined && !next.startsWith("--") ? next : true;
            if (value !== true)
                i++;
            if (name === "query" && typeof value === "string") {
                const eq = value.indexOf("=");
                if (eq < 1)
                    throw new UsageError(`--query expects key=value, got: ${value}`);
                const key = value.slice(0, eq);
                const val = value.slice(eq + 1);
                // Склеенная строка «year=2026&month=12» уходила на сервер одним
                // значением year и давала 400 «Некорректный параметр year» — виноват
                // был month. Отвергаем до сети и говорим, как правильно.
                if (val.includes("&") || key.includes("&")) {
                    throw new UsageError(`each --query takes ONE key=value; repeat the flag for more params (got: ${value})`);
                }
                query[key] = val;
            }
            else {
                flags.set(name, value);
            }
        }
        else {
            positional.push(a);
        }
    }
    return { positional, flags, query };
}
function str(flags, name) {
    const v = flags.get(name);
    return typeof v === "string" ? v : undefined;
}
function parseJson(text) {
    try {
        return JSON.parse(text);
    }
    catch (e) {
        throw new UsageError(`invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
}
async function readStdin() {
    if (process.stdin.isTTY)
        return "";
    const chunks = [];
    for await (const chunk of process.stdin)
        chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString("utf8");
}
function tariffsCachePath() {
    return join(configDir(), "tariffs.json");
}
function readTariffCache() {
    const path = tariffsCachePath();
    if (!existsSync(path))
        return null;
    try {
        const data = JSON.parse(readFileSync(path, "utf8"));
        return Array.isArray(data.items) ? data.items : null;
    }
    catch {
        return null;
    }
}
function asBody(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new UsageError("body must be a JSON object");
    }
    return value;
}
/** Local preview for --dry-run: cached grids, no network. The server stays authoritative. */
function powerPreview(body) {
    const grids = readTariffCache();
    if (!grids) {
        return { available: false, reason: "no tariff cache — run `nalog tariffs` once (without --date) to cache grids" };
    }
    const row = body;
    if (row.year == null || row.month == null)
        return null;
    const preview = previewPower(grids, {
        year: Number(row.year),
        month: Number(row.month),
        meterStart: row.meterStart,
        meterEnd: row.meterEnd,
    });
    return preview;
}
async function warnOnMismatch(flags, body, preview) {
    if (!preview || preview.available !== true)
        return;
    const row = body;
    if (row.year == null || row.month == null)
        return;
    try {
        const res = (await client(flags).get("/power/month", {
            query: { year: String(row.year), month: String(row.month) },
        }));
        const local = typeof preview.costRub === "string" ? preview.costRub : null;
        if (res && res.costRub != null && local != null && res.costRub !== local) {
            process.stderr.write(`${JSON.stringify({ warning: "preview_mismatch", local, server: res.costRub })}\n`);
        }
    }
    catch {
        // Best effort: the save already succeeded, the preview is informational.
    }
}
async function readBody(flags) {
    const inline = str(flags, "json");
    if (inline !== undefined)
        return parseJson(inline);
    const file = str(flags, "file");
    if (file !== undefined)
        return parseJson(readFileSync(file, "utf8"));
    const piped = await readStdin();
    if (!piped.trim()) {
        throw new UsageError("request body required: --json '<json>' | --file path | JSON on stdin");
    }
    return parseJson(piped);
}
function out(value) {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
function client(flags) {
    const info = resolveKey();
    if (!info.key) {
        throw new ApiError(401, `key not found. Create it in the cabinet (Settings → API) and store it: printf '%s' "$KEY" | nalog key set` +
            ` (file ${keysFilePath()}, nalog section, mode 600). Or set NALOG_API_KEY.`, EXIT.auth);
    }
    return createClient({ key: info.key, baseUrl: baseUrl(str(flags, "base-url")) });
}
/** Хвостовые нули у количеств и курсов — только для показа, не для отправки. */
function trimJournalNumbers(body) {
    if (typeof body !== "object" || body === null)
        return body;
    const fields = ["quantity", "toQuantity", "rateUsdt", "toRateUsdt", "rateCbr", "rubReceived"];
    const out = { ...body };
    for (const f of fields) {
        const v = out[f];
        if (typeof v !== "string" || !v.includes("."))
            continue;
        out[f] = v.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
    }
    return out;
}
function listQuery(args) {
    const q = { ...args.query };
    const limit = str(args.flags, "limit");
    const offset = str(args.flags, "offset");
    if (limit !== undefined)
        q.limit = limit;
    if (offset !== undefined)
        q.offset = offset;
    return q;
}
/**
 * Каталоги отдают только id. --with-names джойнит тикер/имя сервиса/имя
 * счётчика на стороне CLI, чтобы агенту не приходилось склеивать вручную.
 */
async function withNames(name, body, flags) {
    const b = body;
    if (!Array.isArray(b?.items))
        return body;
    const c = client(flags);
    if (name === "wallets") {
        const [assets, services] = await Promise.all([
            c.get("/assets", { query: {} }),
            c.get("/services", { query: {} }),
        ]);
        const assetById = new Map(assets.items.map((a) => [a.id, a]));
        const serviceById = new Map(services.items.map((x) => [x.id, x]));
        return {
            ...b,
            items: b.items.map((w) => {
                const a = assetById.get(Number(w.assetId));
                const svc = serviceById.get(Number(w.serviceId));
                return { ...w, ticker: a?.ticker ?? null, network: a?.network ?? null, serviceName: svc?.name ?? null };
            }),
        };
    }
    if (name === "power") {
        const meters = (await c.get("/meters", { query: {} }));
        const byId = new Map(meters.items.map((m) => [m.id, m]));
        return {
            ...b,
            items: b.items.map((r) => {
                const m = r.meterId == null ? undefined : byId.get(Number(r.meterId));
                return { ...r, meterName: m?.name ?? null, meterNumber: m?.number ?? null };
            }),
        };
    }
    return body;
}
const ATTACHMENT_MIME = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
};
function mimeOf(path) {
    const dot = path.lastIndexOf(".");
    const ext = dot >= 0 ? path.slice(dot).toLowerCase() : "";
    const mime = ATTACHMENT_MIME[ext];
    if (!mime)
        throw new UsageError(`unknown extension "${ext}": allowed pdf, png, jpg, jpeg, webp, gif, mp4, webm`);
    return mime;
}
/** Attachment target: a journal row (the server allows fiat only) or a meter reading. */
/**
 * Цель вложения. Остальные ресурсные команды берут id позиционно
 * (`nalog get journal 210`), поэтому `attach` принимает и флаги, и ту же
 * позиционную форму; лишние аргументы — явная ошибка, а не тишина.
 */
function attachmentTarget(flags, positional = []) {
    const journal = str(flags, "journal");
    const meter = str(flags, "meter");
    const extra = positional.slice(1).join(" ");
    const unexpected = () => {
        throw new UsageError(`unexpected positional args: ${extra} — attach takes --journal ID / --meter ID --year Y --month M, or the positional form: attach journal ID / attach meter ID --year Y --month M`);
    };
    if (journal !== undefined && meter !== undefined)
        throw new UsageError("choose one: --journal ID or --meter ID");
    if (journal !== undefined) {
        if (extra)
            unexpected();
        return { path: `/journal/${parseId(journal)}/attachments` };
    }
    if (meter !== undefined) {
        if (extra)
            unexpected();
        const year = str(flags, "year");
        const month = str(flags, "month");
        if (year === undefined || month === undefined)
            throw new UsageError("--meter requires --year and --month");
        return { path: `/meters/${parseId(meter)}/attachments`, query: { year, month } };
    }
    // Позиционная форма — синоним флагов, чтобы паттерн «команда ресурс ID» работал.
    const kind = positional[1];
    const id = positional[2];
    if (kind === "journal" && id !== undefined) {
        if (positional.length > 3)
            unexpected();
        return { path: `/journal/${parseId(id)}/attachments` };
    }
    if (kind === "meter" && id !== undefined) {
        if (positional.length > 3)
            unexpected();
        const year = str(flags, "year");
        const month = str(flags, "month");
        if (year === undefined || month === undefined)
            throw new UsageError("--meter requires --year and --month");
        return { path: `/meters/${parseId(id)}/attachments`, query: { year, month } };
    }
    if (extra)
        unexpected();
    throw new UsageError("need --journal ID or --meter ID --year Y --month M");
}
const HELP = `nalog — mining accounting for Crypto Accounting (https://nalogminer.ru)

First run:
  printf '%s' "$KEY" | nalog key set     # key in ~/.config/nalog/keys.json (nalog section, mode 600), not in the repo
  nalog doctor                          # key, API version, subscription, closed-period boundary
  nalog keys                            # which services are configured (no key values)

Read:
  nalog me | balances | periods
  nalog cbr-rate 2026-12-01
  nalog list journal --query type=mining --query year=2026 --limit 50
  nalog list assets|pools|services|wallets|banks|meters|power
  nalog get journal 42

Write (Idempotency-Key is generated automatically):
  nalog add journal --json '{"opDate":"2026-12-01","type":"mining",...}' [--preview]'
  echo '{"ticker":"PEARL","fullName":"Pearl","network":"Mainnet"}' | nalog add assets
  nalog update journal 42 --file draft.json
  nalog update power --json '{"meterId":1,"year":2026,"month":12,"readDate":"2026-12-31","meterStart":"1000","meterEnd":"1500","miningKwh":"480"}'
                                        # PUT /power edits the month; files omitted = photos kept
  nalog delete journal 42 --yes         # only when the human explicitly asks
  nalog archive 3 | nalog restore 3     # meter

Attachments (meter readings and fiat withdrawals only; PDF/photo/video up to 10 MB, 5 per record):
  nalog attach --journal 42 --file receipt.pdf
  nalog attach --meter 3 --year 2026 --month 12 --file display.png
  nalog attachments --journal 42
  nalog attachment-file --id 7 --out receipt.pdf
  nalog attachment-delete --id 7 --yes

Failure and retry:
  nalog pending                         # unfinished request, if any
  nalog retry                           # retry with the SAME key: no duplicate row

Bybit (read-only, key must be strictly read-only; details: integrations/bybit/README.md):
  echo '{"apiKey":"…","apiSecret":"…"}' | nalog bybit key set
  nalog bybit doctor
  nalog bybit trades --category spot --from 2026-11-01 --to 2026-11-30
  nalog bybit deposits --coin USDT --from 2026-11-01 --to 2026-11-30
  nalog bybit withdrawals --withdraw-type 2 --from 2026-11-01 --to 2026-11-30

SafeTrade (read-only; details: integrations/safetrade/README.md):
  echo '{"apiKey":"…","apiSecret":"…"}' | nalog safetrade key set
  nalog safetrade doctor
  nalog safetrade trades --market btcusdt --from 2026-11-01 --to 2026-11-30
  nalog safetrade deposits --coin usdt --from 2026-11-01 --to 2026-11-30
  nalog safetrade withdrawals --type onchain --from 2026-11-01 --to 2026-11-30

Ankr RPC (chain, read-only; details: integrations/ankr/README.md):
  echo '{"apiKey":"…"}' | nalog ankr key set
  nalog ankr doctor
  nalog ankr balance --address 0x… [--token 0x… | --native] [--chain bsc]
  nalog ankr transfers --address 0x… [--direction in|out|all] [--blocks N | --from-block N --to-block N]
  nalog ankr tx 0x… | --hash 0x… [--token 0x…]

Electricity tariffs (grids are effective-dated; past months never recalculate):
  nalog tariffs [--date YYYY-MM-DD]      # grid at date; no date = all grids + local cache for --dry-run
  nalog add tariff --from 2027-01-01 --file grid.json
                                         # steps: [{toKwh, price}] — fromKwh is computed (0, then ceiling+1)
  nalog delete tariff --from 2027-01-01 --yes

Other:
  nalog call GET /journal --query limit=5
  nalog add journal --json '...' --dry-run
  nalog schema journal                # field / type / required by operation type
  nalog schema power                  # meter readings: strings, files optional (kept when omitted)
  nalog schema tariff                 # grid: validFrom + steps[{toKwh|null, price}], fromKwh is computed
  nalog keys [--check] | nalog skill check --dir PATH | nalog skill update --dir PATH
  nalog skill install --workspace PATH | version | help

Flags: --json --file --query k=v --limit --offset --idem KEY --dry-run --base-url URL --yes
Exit codes: 0 success · 2 data/rule · 3 key · 4 rate limit · 5 outcome unknown (nalog retry) · 6 usage error
Resources: ${resourceNames().join(", ")}
`;
async function run() {
    const args = parseArgs(process.argv.slice(2));
    const cmd = args.positional[0] ?? "help";
    // --help wins over body validation: `nalog update power --help` must print help,
    // not "request body required". Checked before the switch and before any stdin read.
    if (args.flags.has("help")) {
        process.stdout.write(HELP);
        return EXIT.ok;
    }
    const dryRun = args.flags.has("dry-run");
    const idem = str(args.flags, "idem");
    switch (cmd) {
        case "help":
        case "--help":
        case "-h": {
            process.stdout.write(HELP);
            return EXIT.ok;
        }
        case "version": {
            const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
            // `api` is the contract version, not the install version: they move
            // independently and a mismatch is not "the skill is outdated".
            out({ cliPackage: pkg.version ?? null, api: apiVersion(), note: "cliPackage is this CLI; api is the contract it speaks" });
            return EXIT.ok;
        }
        case "key": {
            const sub = args.positional[1];
            if (sub !== "set")
                throw new UsageError("use: printf '%s' \"$KEY\" | nalog key set");
            const raw = (await readStdin()).trim();
            if (!raw)
                throw new UsageError("pass the key on stdin: printf '%s' \"$KEY\" | nalog key set");
            if (!raw.startsWith(KEY_PREFIX)) {
                throw new UsageError(`key must start with ${KEY_PREFIX} — take it from the cabinet, do not invent one`);
            }
            const path = saveKey(raw);
            out({ ok: true, path, mode: "600" });
            return EXIT.ok;
        }
        case "doctor": {
            const info = resolveKey();
            if (!info.key) {
                throw new ApiError(401, `key not found: printf '%s' "$KEY" | nalog key set (file ${keysFilePath()})`, EXIT.auth);
            }
            const base = baseUrl(str(args.flags, "base-url"));
            const api = createClient({ key: info.key, baseUrl: base });
            let serverVersion = null;
            try {
                const res = await fetch(`${base}/openapi.json`, { signal: AbortSignal.timeout(15_000) });
                const body = (await res.json());
                serverVersion = body.info?.version ?? null;
            }
            catch {
                serverVersion = null;
            }
            const me = await api.get("/me");
            const periods = await api.get("/periods");
            const skillVersion = apiVersion();
            const warnings = [];
            if (info.source === "file" && info.mode && info.mode !== "600") {
                warnings.push(`mode of ${info.path}: ${info.mode}, need 600`);
            }
            if (!serverVersion) {
                warnings.push("could not read /openapi.json — server version unknown");
            }
            else if (serverVersion !== skillVersion) {
                warnings.push(`server API is ${serverVersion}, skill knows ${skillVersion} — update the skill from the repository`);
            }
            out({
                ok: warnings.length === 0,
                key: {
                    source: info.source,
                    path: info.path,
                    mode: info.mode,
                    prefix: `${info.key.slice(0, 12)}…`,
                },
                api: { skill: skillVersion, server: serverVersion, match: serverVersion === skillVersion },
                me,
                periods,
                integrations: integrationStatus(),
                warnings,
            });
            return serverVersion && serverVersion !== skillVersion ? EXIT.data : EXIT.ok;
        }
        case "me":
        case "balances":
        case "periods": {
            out(await client(args.flags).get(`/${cmd}`, { query: listQuery(args) }));
            return EXIT.ok;
        }
        case "cbr-rate": {
            const date = args.positional[1];
            if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
                throw new UsageError("date must be YYYY-MM-DD: nalog cbr-rate 2026-12-01");
            }
            out(await client(args.flags).get("/cbr-rate", { query: { date } }));
            return EXIT.ok;
        }
        case "tariffs": {
            const date = str(args.flags, "date");
            const res = await client(args.flags).get("/tariffs", date ? { query: { date } } : undefined);
            if (!date) {
                ensureConfigDir();
                const items = res.items ?? [];
                writeFileSync(tariffsCachePath(), `${JSON.stringify({ savedAt: new Date().toISOString(), items }, null, 2)}\n`);
            }
            out(res);
            return EXIT.ok;
        }
        case "list": {
            const name = args.positional[1];
            if (!name)
                throw new UsageError(`name a resource: ${resourceNames().join(", ")}`);
            const r = assertMethod(name, "GET");
            const query = listQuery(args);
            // Сервер молча игнорирует неизвестные ключи: `list wallets --query
            // serviceId=1` возвращал кошельки всех сервисов. Проверяем по контракту.
            assertQuery(r.path, query);
            const body = await client(args.flags).get(r.path, { query });
            out(args.flags.has("with-names") ? await withNames(name, body, args.flags) : body);
            return EXIT.ok;
        }
        case "get": {
            const name = args.positional[1];
            if (!name)
                throw new UsageError(`name a resource: ${resourceNames().join(", ")}`);
            const r = assertMethod(name, "GET");
            if (name === "power") {
                // У показаний нет id: месяц адресуется ключом meterId+year+month.
                const meterId = Number(str(args.flags, "meter") ?? args.positional[2]);
                const year = Number(str(args.flags, "year"));
                const month = Number(str(args.flags, "month"));
                if (!Number.isInteger(meterId) || meterId < 1)
                    throw new UsageError("get power requires --meter ID");
                if (!Number.isInteger(year) || year < 2000 || year > 2100)
                    throw new UsageError("get power requires --year YYYY");
                if (!Number.isInteger(month) || month < 1 || month > 12)
                    throw new UsageError("get power requires --month 1-12");
                const list = (await client(args.flags).get("/power", { query: { year, meterId } }));
                const row = (list.items ?? []).find((item) => Number(item.month) === month);
                if (!row) {
                    throw new ApiError(404, `no readings for meter ${meterId}, ${year}-${String(month).padStart(2, "0")}`, EXIT.data, "ERR_NOT_FOUND");
                }
                // withNames отдаёт список; для get нужна сама строка месяца, не обёртка.
                const named = args.flags.has("with-names")
                    ? (await withNames("power", { items: [row] }, args.flags)).items?.[0]
                    : undefined;
                out(named ?? row);
                return EXIT.ok;
            }
            if (!r.id)
                throw new UsageError(`resource "${name}" has no get-by-id — use nalog get power --meter M --year Y --month M or nalog list ${name}`);
            const id = parseId(args.positional[2]);
            const body = await client(args.flags).get(`${r.path}/${id}`);
            // Количества приходят с 12 знаками («1.234000000000»). Это шум в глазах
            // агента; округляем только в выводе, тело запроса не трогаем.
            out(name === "journal" ? trimJournalNumbers(body) : body);
            return EXIT.ok;
        }
        case "add": {
            const rawName = args.positional[1];
            if (!rawName)
                throw new UsageError(`name a resource: ${resourceNames().join(", ")}, tariff`);
            if (rawName === "tariff" || rawName === "tariffs") {
                const body = asBody(await readBody(args.flags));
                const from = str(args.flags, "from");
                if (from)
                    body.validFrom = from;
                if (typeof body.validFrom !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.validFrom)) {
                    throw new UsageError("tariff needs validFrom YYYY-MM-DD (in the body or --from)");
                }
                if (!Array.isArray(body.steps) || body.steps.length === 0) {
                    throw new UsageError("tariff needs steps: [{toKwh|null, price}] — do not send fromKwh, the server sets 0 then ceiling+1");
                }
                // Порядок проверяем локально, до сети: dry-run не ходит в интернет, и
                // мусорная сетка (убывание, null не последним) должна давать exit 6.
                const check = checkTariffOrder(body.steps, String(body.validFrom));
                if (check.problems.length)
                    throw new UsageError(check.problems[0] ?? "Сетка неверна");
                const result = (await client(args.flags).post("/tariffs", { body, dryRun, idempotencyKey: idem }));
                const serverWarnings = Array.isArray(result.warnings) ? result.warnings : [];
                out({ ...result, warnings: [...new Set([...check.warnings, ...serverWarnings])] });
                return EXIT.ok;
            }
            const name = rawName;
            const r = assertMethod(name, "POST");
            const body = validateDraft(name, coercePowerNumbers(name, await readBody(args.flags)));
            if (name === "journal")
                assertJournalRules(body);
            if (name === "power") {
                const empty = args.flags.has("empty");
                if (empty && !args.flags.has("yes")) {
                    throw new UsageError("--empty deletes the month readings; add --yes to confirm");
                }
                assertPowerRules(body, { empty });
            }
            const preview = name === "power" ? powerPreview(body) : null;
            const result = (await client(args.flags).post(r.path, { body, dryRun, idempotencyKey: idem }));
            // --preview: вернуть строку как её сохранил сервер (rateCbr, rubReceived,
            // вычисленные суммы) — иначе после add journal агент делает get вслепую.
            if (args.flags.has("preview") && name === "journal" && !dryRun && typeof result.id === "number") {
                const saved = await client(args.flags).get(`${r.path}/${result.id}`);
                out({ ok: true, ...result, row: trimJournalNumbers(saved) });
                return EXIT.ok;
            }
            // --preview требует реальной записи: серверные поля (rateCbr, суммы)
            // появляются только после неё. С --dry-run честно говорим, что видим
            // лишь конверт запроса, а не «что запишется».
            if (args.flags.has("preview") && name === "journal" && dryRun) {
                out({
                    ...result,
                    previewNote: "--preview returns the stored row and needs a real write; with --dry-run you get only the request envelope (no server-filled rateCbr or sums)",
                });
                return EXIT.ok;
            }
            out(preview ? { ...result, preview } : result);
            if (name === "power" && !dryRun)
                await warnOnMismatch(args.flags, body, preview);
            return EXIT.ok;
        }
        case "update": {
            const name = args.positional[1];
            if (!name)
                throw new UsageError(`name a resource: ${resourceNames().join(", ")}`);
            if (name === "tariff" || name === "tariffs") {
                const from = str(args.flags, "from") ?? args.positional[2];
                if (!from || !/^\d{4}-\d{2}-\d{2}$/.test(from)) {
                    throw new UsageError("update tariff requires --from YYYY-MM-DD (the grid's validFrom)");
                }
                const body = asBody(await readBody(args.flags));
                body.validFrom = from;
                if (!Array.isArray(body.steps) || body.steps.length === 0) {
                    throw new UsageError("tariff needs steps: [{toKwh|null, price}] — do not send fromKwh, the server sets 0 then ceiling+1");
                }
                const check = checkTariffOrder(body.steps, from);
                if (check.problems.length)
                    throw new UsageError(check.problems[0] ?? "Сетка неверна");
                const result = (await client(args.flags).put(`/tariffs/${from}`, { body, dryRun, idempotencyKey: idem }));
                const serverWarnings = Array.isArray(result.warnings) ? result.warnings : [];
                out({ ...result, warnings: [...new Set([...check.warnings, ...serverWarnings])] });
                return EXIT.ok;
            }
            const r = assertMethod(name, "PUT");
            let body;
            try {
                body = validateDraft(name, coercePowerNumbers(name, await readBody(args.flags)));
                if (name === "journal")
                    assertJournalRules(body);
            }
            catch (error) {
                // PUT заменяет запись целиком: частичное тело (только comment) раньше давало
                // разные ошибки в зависимости от того, что успело отвалиться. Говорим одно
                // и то же и сразу подсказываем, что делать.
                if (name === "journal" && error instanceof UsageError) {
                    const id = args.positional[2] ?? "ID";
                    throw new UsageError(`update journal replaces the whole row, it is not a partial patch — ${error.message}. Run \`nalog get journal ${id}\` and resend every field`);
                }
                throw error;
            }
            if (name === "power") {
                const empty = args.flags.has("empty");
                if (empty && !args.flags.has("yes")) {
                    throw new UsageError("--empty deletes the month readings; add --yes to confirm");
                }
                assertPowerRules(body, { empty });
            }
            // power is keyed by meterId/year/month, not by id: PUT /power edits the month.
            const target = r.id ? `${r.path}/${parseId(args.positional[2])}` : r.path;
            const preview = name === "power" ? powerPreview(body) : null;
            const result = await client(args.flags).put(target, { body, dryRun, idempotencyKey: idem });
            out(preview ? { ...result, preview } : result);
            if (name === "power" && !dryRun)
                await warnOnMismatch(args.flags, body, preview);
            return EXIT.ok;
        }
        case "delete": {
            const rawName = args.positional[1];
            if (!rawName)
                throw new UsageError(`name a resource: ${resourceNames().join(", ")}`);
            if (rawName === "tariff" || rawName === "tariffs") {
                const from = str(args.flags, "from") ?? args.positional[2];
                if (!from || !/^\d{4}-\d{2}-\d{2}$/.test(from)) {
                    throw new UsageError("delete tariff requires --from YYYY-MM-DD");
                }
                if (!args.flags.has("yes")) {
                    throw new UsageError("delete requires --yes: delete only when the human explicitly asks");
                }
                out(await client(args.flags).del(`/tariffs/${from}`, { dryRun, idempotencyKey: idem }));
                return EXIT.ok;
            }
            if (rawName === "power" || rawName === "powers") {
                // Удаление месяца = POST /power с пустыми показаниями (сервер так чистит).
                // Делаем явную команду: «delete power» читается, «add --empty» — нет.
                const meterId = Number(str(args.flags, "meter") ?? args.positional[2]);
                const year = Number(str(args.flags, "year"));
                const month = Number(str(args.flags, "month"));
                if (!Number.isInteger(meterId) || meterId < 1)
                    throw new UsageError("delete power requires --meter ID");
                if (!Number.isInteger(year) || year < 2000 || year > 2100)
                    throw new UsageError("delete power requires --year YYYY");
                if (!Number.isInteger(month) || month < 1 || month > 12)
                    throw new UsageError("delete power requires --month 1-12");
                // --dry-run ничего не удаляет: превью показываем без подтверждения.
                if (!args.flags.has("yes") && !dryRun) {
                    throw new UsageError("delete requires --yes: delete only when the human explicitly asks");
                }
                // Сначала смотрим, есть ли месяц: сервер на пустое тело всегда отвечает
                // ok: true, и агент не понимает, удалил он что-то или промахнулся.
                const existing = (await client(args.flags).get("/power", { query: { year, meterId } }));
                const existed = (existing.items ?? []).some((row) => Number(row.month) === month);
                const result = await client(args.flags).post("/power", { body: { meterId, year, month }, dryRun, idempotencyKey: idem });
                out({ ...result, deleted: existed });
                return EXIT.ok;
            }
            const name = rawName;
            const r = assertMethod(name, "DELETE");
            const id = parseId(args.positional[2]);
            if (!args.flags.has("yes")) {
                throw new UsageError("delete requires --yes: delete only when the human explicitly asks");
            }
            // Уже удалённая запись раньше отвечала тем же ok: true, что и реальное
            // удаление. Сначала смотрим, есть ли она: пропавшая — deleted: false.
            if (!dryRun && name === "journal") {
                let existed = true;
                try {
                    await client(args.flags).get(`${r.path}/${id}`);
                }
                catch (e) {
                    if (e instanceof ApiError && e.status === 404)
                        existed = false;
                    else
                        throw e;
                }
                if (!existed) {
                    out({ ok: true, deleted: false });
                    return EXIT.ok;
                }
            }
            const result = await client(args.flags).del(`${r.path}/${id}`, { dryRun, idempotencyKey: idem });
            out({ ...result, deleted: true });
            return EXIT.ok;
        }
        case "archive":
        case "restore": {
            const id = parseId(args.positional[1]);
            out(await client(args.flags).post(`/meters/${id}/${cmd}`, { dryRun, idempotencyKey: idem }));
            return EXIT.ok;
        }
        case "attach": {
            const file = str(args.flags, "file");
            if (!file)
                throw new UsageError("need --file path to a PDF/photo");
            const target = attachmentTarget(args.flags, args.positional);
            let buf;
            try {
                buf = readFileSync(file);
            }
            catch {
                throw new UsageError(`could not read file: ${file}`);
            }
            if (buf.length === 0)
                throw new UsageError("empty file");
            if (buf.length > 10_000_000)
                throw new UsageError("file is larger than 10 MB");
            const mime = mimeOf(file);
            const name = str(args.flags, "name") ?? basename(file);
            const body = { name, mime, dataUrl: `data:${mime};base64,${buf.toString("base64")}` };
            const uploaded = (await client(args.flags).post(target.path, {
                body,
                query: target.query,
                dryRun,
                idempotencyKey: idem,
            }));
            // Единый признак успеха у всех мутаций: {"ok": true, id, name, mime, size}.
            out({ ok: true, ...uploaded });
            return EXIT.ok;
        }
        case "attachments": {
            const target = attachmentTarget(args.flags, args.positional);
            out(await client(args.flags).get(target.path, { query: target.query }));
            return EXIT.ok;
        }
        case "attachment-file": {
            const id = parseId(str(args.flags, "id"));
            const outPath = str(args.flags, "out");
            if (!outPath)
                throw new UsageError("need --out path to save the file");
            const { bytes, contentType } = await client(args.flags).download(`/attachments/${id}/file`);
            writeFileSync(outPath, bytes);
            out({ ok: true, path: outPath, size: bytes.length, contentType });
            return EXIT.ok;
        }
        case "attachment-delete": {
            const id = parseId(str(args.flags, "id"));
            if (!args.flags.has("yes")) {
                throw new UsageError("delete requires --yes: delete only when the human explicitly asks");
            }
            try {
                const att = await client(args.flags).del(`/attachments/${id}`, { dryRun, idempotencyKey: idem });
                out({ ...att, deleted: true });
            }
            catch (e) {
                // Как и у journal: отсутствующее вложение — не ошибка, а deleted:false.
                if (e instanceof ApiError && e.status === 404) {
                    out({ ok: true, deleted: false });
                }
                else {
                    throw e;
                }
            }
            return EXIT.ok;
        }
        case "pending": {
            out(readPending() ?? { pending: null });
            return EXIT.ok;
        }
        case "retry": {
            const p = readPending();
            if (!p) {
                out({ ok: true, pending: null, message: "no unfinished requests" });
                return EXIT.ok;
            }
            const result = await client(args.flags).call(p.method, p.path, {
                body: p.body ?? undefined,
                idempotencyKey: p.idempotencyKey,
                dryRun,
            });
            out(result);
            return EXIT.ok;
        }
        case "call": {
            const method = (args.positional[1] ?? "").toUpperCase();
            const path = args.positional[2];
            if (!["GET", "POST", "PUT", "DELETE"].includes(method) || !path?.startsWith("/")) {
                throw new UsageError("usage: nalog call GET /journal --query limit=5");
            }
            const body = method === "GET" ? undefined : validateCallBody(await readBody(args.flags));
            const query = listQuery(args);
            assertQuery(path, query);
            out(await client(args.flags).call(method, path, {
                body,
                query,
                dryRun,
                idempotencyKey: idem,
            }));
            return EXIT.ok;
        }
        case "keys": {
            const services = listConfiguredServices();
            if (!args.flags.has("check")) {
                out({ file: keysFilePath(), services });
                return EXIT.ok;
            }
            out({ file: keysFilePath(), services, checks: await checkServiceKeys(args) });
            return EXIT.ok;
        }
        case "skill": {
            const sub = args.positional[1];
            if (sub === "check")
                return await runSkillCheck(args);
            if (sub === "install")
                return await runSkillInstall(args);
            if (sub === "update")
                return await runSkillUpdate(args);
            throw new UsageError("use: nalog skill check --dir PATH | nalog skill update --dir PATH | nalog skill install --workspace PATH");
        }
        case "schema":
            return await runSchema(args);
        case "bybit":
            return runBybit(args);
        case "safetrade":
            return runSafetrade(args);
        case "ourbit":
            return runOurbit(args);
        case "ankr":
            return runAnkr(args);
        default:
            throw new UsageError(`unknown command "${cmd}". Run: nalog help`);
    }
}
async function runSkillCheck(args) {
    const dir = str(args.flags, "dir") ?? process.cwd();
    const skillPath = join(dir, "SKILL.md");
    const problems = [];
    if (!existsSync(skillPath))
        problems.push(`SKILL.md missing in ${dir}`);
    if (!existsSync(join(dir, "api", "openapi.json")))
        problems.push("api/openapi.json missing next to SKILL.md");
    if (!existsSync(join(dir, "integrations")))
        problems.push("integrations/ missing next to SKILL.md");
    let skillApi = null;
    if (existsSync(skillPath)) {
        const text = readFileSync(skillPath, "utf8");
        const match = text.match(/^api_version:\s*"([^"]+)"/m);
        skillApi = match?.[1] ?? null;
        if (!skillApi)
            problems.push("SKILL.md has no api_version");
    }
    const cliApi = apiVersion();
    if (skillApi && skillApi !== cliApi) {
        problems.push(`SKILL.md api_version ${skillApi} != CLI contract ${cliApi}`);
    }
    let serverApi = null;
    const key = resolveKey();
    if (key.key) {
        try {
            const base = baseUrl(str(args.flags, "base-url"));
            const res = await fetch(`${base}/openapi.json`, { signal: AbortSignal.timeout(15_000) });
            const body = (await res.json());
            serverApi = body.info?.version ?? null;
            if (serverApi && skillApi && serverApi !== skillApi) {
                problems.push(`server API ${serverApi} != SKILL.md ${skillApi}`);
            }
        }
        catch (e) {
            problems.push(`server openapi.json unreachable: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    out({
        ok: problems.length === 0,
        dir,
        skillApi,
        cliApi,
        serverApi,
        problems,
        // Доки в рабочей копии отстают после каждого обновления пакета — сразу
        // говорим, чем это лечится, вместо ручного копирования файлов.
        ...(problems.length ? { next: [`nalog skill update --dir ${dir}`] } : {}),
    });
    return problems.length === 0 ? EXIT.ok : EXIT.data;
}
const JOURNAL_FIELDS = [
    { field: "opDate", type: "YYYY-MM-DD", required: ["mining", "fiat"] },
    { field: "type", type: "mining|fiat", required: ["mining", "fiat"], note: "swap and transfer are gone" },
    { field: "assetId", type: "int", required: ["mining", "fiat"] },
    { field: "quantity", type: "decimal > 0", required: ["mining", "fiat"] },
    { field: "txid", type: "string", required: ["mining"], note: "payout txid; goes into the tax report" },
    { field: "comment", type: "string", required: [] },
    { field: "rateUsdt", type: "decimal > 0", required: ["mining"], note: "price to USDT; for USDT send 1; not needed on a withdrawal" },
    { field: "rateCbr", type: "decimal > 0", required: [], note: "filled by the server from the official CBR rate on opDate; do not send it" },
    { field: "fromPoolId", type: "int", required: [], note: "mining: required when the wallet kind is pool; forbidden for a solo wallet (omit it)" },
    { field: "algorithmId", type: "int", required: [], note: "mining: required when the mined coin has 2+ algorithms; must be one of them" },
    { field: "equipmentIds", type: "int[]", required: [], note: "mining: devices that earned this payout; only devices with a hashrate preset for the algorithm are offered" },
    { field: "fromAddress", type: "string", required: [], note: "mining: pool payout address (АдрИдентифПул); pick it from `nalog list pools` addresses" },
    { field: "watcherUrl", type: "string (500)", required: [], note: "mining with a pool: public worker stats page; alternative to watcherAbsent" },
    { field: "watcherAbsent", type: "boolean", required: [], note: "mining with a pool: true = mining without a watcher link; cleared when watcherUrl is set" },
    { field: "toServiceId", type: "int", required: ["mining"] },
    { field: "toWalletId", type: "int", required: ["mining"], note: "id from `nalog list wallets`; the receiving wallet is the anchor of the deal" },
    { field: "fromServiceId", type: "int", required: ["fiat"], note: "where the withdrawal came from" },
    { field: "fromWalletId", type: "int", required: [], note: "optional; balances are not checked" },
    { field: "rubReceived", type: "decimal > 0", required: ["fiat"], note: "fiat: the rubles actually received; no CBR rate needed" },
    { field: "toBankId", type: "int", required: ["fiat"], note: "id from `nalog list banks`" },
];
async function runSchema(args) {
    const resource = args.positional[1] ?? "";
    if (resource === "journal") {
        out({
            resource: "journal",
            fields: JOURNAL_FIELDS,
            hint: "same rules as the local dry-run; the server can still reject catalog mismatches with exit 2",
        });
        return EXIT.ok;
    }
    if (resource === "power") {
        out({
            resource: "power",
            fields: [
                { name: "meterId", type: "integer id", required: "always" },
                { name: "year", type: "integer", required: "always" },
                { name: "month", type: "integer 1-12", required: "always" },
                { name: "readDate", type: "YYYY-MM-DD", required: "yes, unless empty:true" },
                { name: "meterStart", type: "string number", required: "yes; numbers are accepted and stringified" },
                { name: "meterEnd", type: "string number", required: "yes; must be >= meterStart" },
                { name: "miningKwh", type: "string number", required: "yes; must be <= meterEnd - meterStart" },
                { name: "comment", type: "string", required: "no" },
            ],
            hint: "POST creates or overwrites; PUT edits an existing month. Attachments are not part of this body — use `nalog attach --meter ID --year Y --month M`. Omitting all four readings would DELETE the month: the CLI refuses it unless you pass --empty --yes",
        });
        return EXIT.ok;
    }
    if (resource === "tariff" || resource === "tariffs") {
        out({
            resource: "tariff",
            fields: [
                { field: "validFrom", type: "YYYY-MM-DD", required: ["always"], note: "date the grid takes effect; may be in the past" },
                { field: "steps", type: "[{toKwh, price}]", required: ["always"] },
                { field: "steps[].toKwh", type: "string number | null", required: ["always"], note: "ceiling of the step; null only for the last, open-ended step" },
                { field: "steps[].price", type: "string number > 0", required: ["always"] },
                { field: "steps[].fromKwh", type: "—", required: [], note: "do not send: the server sets 0 for the first step, then previous ceiling + 1" },
            ],
            hint: "the person sets only the ceiling and the price; a gap larger than 1 kWh is rejected; 3900/3900 is one boundary, not two charges; the month cost is tiers on the sum of all meters",
        });
        return EXIT.ok;
    }
    if (resource === "asset" || resource === "assets") {
        out({
            resource: "asset",
            fields: [
                { field: "ticker", type: "string (32)", required: ["always"] },
                { field: "fullName", type: "string (120)", required: ["always"] },
                { field: "network", type: "string (40)", required: ["always"], note: "same coin on two networks = two assets, one FNS code" },
                { field: "forMining", type: "boolean", required: [], note: "default true; false = withdrawal-only" },
                { field: "forFiat", type: "boolean", required: [], note: "default true" },
                { field: "algorithmIds", type: "int[]", required: ["mining"], note: "required when forMining; FORBIDDEN and cleared when forMining is false" },
                { field: "fnsAssetCode", type: "string 4 digits", required: [], note: "currency code for the FNS report; take it from the picker, never invent one; cleared when forMining is false" },
                { field: "fnsAssetSource", type: "fns | own | null", required: [], note: "own = a free code the FNS has not confirmed; the server issues it (dictionary max + 1)" },
            ],
            hint: "algorithmIds and fnsAssetCode are ignored for a withdrawal-only coin; omit a field to keep the stored value, send \"\" to clear",
        });
        return EXIT.ok;
    }
    if (resource === "algorithm" || resource === "algorithms") {
        out({
            resource: "algorithm",
            fields: [
                { field: "name", type: "string", required: ["always"], note: "free text, unique per cabinet, case-insensitive" },
                { field: "fnsAlgorithmCode", type: "string 4 digits", required: [], note: "from the FNS dictionary; never invent one" },
                { field: "fnsAlgorithmSource", type: "fns | own | null", required: [] },
            ],
            hint: "an algorithm is referenced by asset_algorithms and by equipment-algorithms; delete is refused while either uses it",
        });
        return EXIT.ok;
    }
    if (resource === "equipment-algorithm" || resource === "equipment-algorithms") {
        out({
            resource: "equipment-algorithm",
            fields: [
                { field: "equipmentId", type: "int", required: ["always"] },
                { field: "algorithmId", type: "int", required: ["always"] },
                { field: "hashrateHs", type: "string number > 0", required: ["always"], note: "store H/s; convert from kH/s..TH/s (1 TH/s = 1e12)" },
                { field: "applyToModel", type: "boolean", required: [], note: "true = write the same hashrate to every device of this brand+model" },
            ],
            hint: "this is the hashrate preset: one card on one algorithm gives the same hashrate to every coin of that algorithm; closed periods are checked for all targets before writing",
        });
        return EXIT.ok;
    }
    if (resource === "pool" || resource === "pools") {
        out({
            resource: "pool",
            fields: [
                { field: "name", type: "string", required: ["always"] },
                { field: "url", type: "string", required: [], note: "watch out: a pool url is not a watcher link" },
                { field: "assets", type: "[{assetId, algorithmId}]", required: [], note: "what the pool pays and on which algorithm; only coins with forMining are offered" },
                { field: "addresses", type: "[{assetId, address, note}]", required: [], note: "payout addresses the pool pays FROM (АдрИдентифПул); an address used in a deal cannot be removed" },
            ],
            hint: "assets/addresses omitted = keep the stored list, [] = clear the unused ones",
        });
        return EXIT.ok;
    }
    if (resource === "wallet" || resource === "wallets") {
        out({
            resource: "wallet",
            fields: [
                { field: "serviceId", type: "int", required: ["always"] },
                { field: "assetId", type: "int", required: ["always"], note: "the receiving coin; a deal's coin always equals this" },
                { field: "address", type: "string (1024)", required: ["always"] },
                { field: "kind", type: "pool | solo", required: [], note: "default pool" },
                { field: "poolId", type: "int | null", required: [], note: "required logic: pool kind needs a pool, solo kind forbids one; null unlinks" },
            ],
            hint: "the deal is built from this wallet: coin, pool/solo and pool come from here",
        });
        return EXIT.ok;
    }
    if (resource === "equipment") {
        out({
            resource: "equipment",
            fields: [
                { field: "name", type: "string", required: ["always"], note: "уникально в кабинете без учёта регистра; в отчёт ФНС не идёт" },
                { field: "kind", type: "asic | gpu_rig | pc_gpu | pc_cpu | other", required: ["always"], note: "в отчёт ФНС не идёт" },
                { field: "brand", type: "string", required: ["always"], note: "идёт в отчёт ФНС" },
                { field: "model", type: "string", required: ["always"], note: "идёт в отчёт ФНС" },
                { field: "powerW", type: "integer 1..100000", required: ["always"], note: "паспортная мощность, идёт в отчёт ФНС; расход электричества считается по счётчикам" },
                { field: "serial", type: "string", required: ["always"], note: "уникален в кабинете; идёт в отчёт ФНС всегда" },
                { field: "locationId", type: "integer | null", required: [], note: "id из `nalog list locations`; смена действует со следующего месяца" },
                { field: "activeFrom", type: "string YYYY-MM", required: [], note: "с какого месяца устройство считается; по умолчанию текущий. В отчёт ФНС не идёт" },
                { field: "lockedMonths", type: "string[] MM.YYYY", required: [], note: "только чтение: месяцы сданных отчётов, где устройство участвовало; при непустом activeFrom менять нельзя" },
                { field: "note", type: "string", required: [], note: "в отчёт ФНС не идёт" },
            ],
            hint: "часы работы не передаются: их выводит сервер из показаний счётчиков",
        });
        return EXIT.ok;
    }
    if (resource === "location" || resource === "locations") {
        out({
            resource: "location",
            fields: [
                { field: "name", type: "string", required: ["always"], note: "уникально в кабинете без учёта регистра" },
                { field: "address", type: "string", required: [], note: "подставляется в счётчик; руками в счётчике не вводится" },
            ],
            hint: "удалить локацию можно, только пока на неё не ссылаются счётчики или оборудование; иначе — архив",
        });
        return EXIT.ok;
    }
    throw new UsageError("use: nalog schema journal | nalog schema power | nalog schema tariff | nalog schema asset | nalog schema algorithm | nalog schema pool | nalog schema wallet | nalog schema equipment | nalog schema equipment-algorithms | nalog schema locations");
}
/** power readings are strings on the server; numbers are accepted here and stringified. */
function coercePowerNumbers(name, body) {
    if (name !== "power")
        return body;
    const next = { ...body };
    for (const key of ["meterStart", "meterEnd", "miningKwh"]) {
        if (typeof next[key] === "number")
            next[key] = String(next[key]);
    }
    return next;
}
/**
 * Обновляет доки навыка в рабочей копии из установленного пакета.
 * `install` кладёт дерево в <workspace>/skills/…, а `update` освежает уже
 * лежащую копию: после каждого релиза SKILL.md/CHANGELOG иначе отстают.
 */
/** Относительные пути файлов источника — чтобы сравнить копию с пакетом. */
function collectFiles(root, rel) {
    const abs = join(root, rel);
    if (!existsSync(abs))
        return [];
    let st;
    try {
        st = statSync(abs);
    }
    catch {
        return [];
    }
    if (st.isFile())
        return [rel];
    const out = [];
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
        const child = join(rel, entry.name);
        if (entry.isDirectory())
            out.push(...collectFiles(root, child));
        else
            out.push(child);
    }
    return out;
}
async function runSkillUpdate(args) {
    const dir = str(args.flags, "dir") ?? process.cwd();
    if (!existsSync(dir))
        throw new UsageError(`directory not found: ${dir}`);
    if (!existsSync(join(dir, "SKILL.md"))) {
        throw new UsageError(`no SKILL.md in ${dir} — use nalog skill install --workspace <workspace>`);
    }
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const items = ["SKILL.md", "integrations", "api", "install", "README.md", "CHANGELOG.md"];
    const copied = [];
    const changed = [];
    const unchanged = [];
    for (const item of items) {
        const src = join(root, item);
        if (!existsSync(src))
            continue;
        // Сравниваем побайтово до копирования: агент должен видеть разницу между
        // «ничего не поменялось» и «обновил N файлов», а не только ok: true.
        for (const rel of collectFiles(root, item)) {
            const dest = join(dir, rel);
            let same = false;
            if (existsSync(dest)) {
                try {
                    same = readFileSync(join(root, rel)).equals(readFileSync(dest));
                }
                catch {
                    same = false;
                }
            }
            (same ? unchanged : changed).push(rel);
        }
        cpSync(src, join(dir, item), { recursive: true });
        copied.push(item);
    }
    out({
        ok: true,
        dir,
        copied,
        changed,
        unchanged,
        updatedThisRun: changed.length > 0,
        next: [`nalog skill check --dir ${dir}`],
    });
    return EXIT.ok;
}
async function runSkillInstall(args) {
    const ws = str(args.flags, "workspace");
    if (!ws)
        throw new UsageError("use: nalog skill install --workspace <agent workspace path>");
    if (!existsSync(ws))
        throw new UsageError(`workspace not found: ${ws}`);
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const dest = join(ws, "skills", "nalog-miner-skill");
    mkdirSync(dest, { recursive: true });
    const copied = [];
    for (const item of ["SKILL.md", "integrations", "api", "install", "README.md", "CHANGELOG.md"]) {
        const src = join(root, item);
        if (!existsSync(src))
            continue;
        cpSync(src, join(dest, item), { recursive: true });
        copied.push(item);
    }
    out({
        ok: true,
        dest,
        copied,
        next: [
            `nalog skill check --dir ${dest}`,
            "openclaw skills list --json --agent <id>  # confirm nalog-miner-skill is listed",
            "start a new session or turn: the current session does not reload the skill registry",
        ],
    });
    return EXIT.ok;
}
function integrationStatus() {
    const configured = listConfiguredServices()
        .map((s) => s.service)
        .filter((s) => s !== "nalog");
    return {
        configured,
        hint: configured.length
            ? "run `nalog keys --check` to verify exchange and blockchain keys"
            : "no exchange or blockchain keys configured; `nalog keys` lists services",
    };
}
async function checkServiceKeys(args) {
    const checks = [];
    const opts = { baseUrl: str(args.flags, "base-url") };
    const nalog = resolveKey();
    if (nalog.key) {
        try {
            await createClient({ key: nalog.key, baseUrl: baseUrl(opts.baseUrl) }).get("/me");
            checks.push({ service: "nalog", ok: true });
        }
        catch (e) {
            checks.push({ service: "nalog", ok: false, reason: e instanceof Error ? e.message : String(e) });
        }
    }
    const bybit = resolveBybitCreds();
    if (bybit.creds) {
        try {
            const info = await bybitGet("/v5/user/query-api", {}, bybit.creds, opts);
            assertReadOnly(info);
            checks.push({ service: "bybit", ok: true, readOnly: true });
        }
        catch (e) {
            checks.push({ service: "bybit", ok: false, readOnly: false, reason: e instanceof Error ? e.message : String(e) });
        }
    }
    const safetrade = resolveSafetradeCreds();
    if (safetrade.creds) {
        try {
            await safetradeGet("/trade/account/members/me", {}, safetrade.creds, opts);
            checks.push({ service: "safetrade", ok: true, note: "reachable; SafeTrade has no permissions endpoint" });
        }
        catch (e) {
            checks.push({ service: "safetrade", ok: false, reason: e instanceof Error ? e.message : String(e) });
        }
    }
    const ankr = resolveAnkrKey();
    if (ankr.key) {
        try {
            await ankrCall("eth_chainId", [], ankr.key, { chain: "bsc" });
            checks.push({ service: "ankr", ok: true });
        }
        catch (e) {
            checks.push({ service: "ankr", ok: false, reason: e instanceof Error ? e.message : String(e) });
        }
    }
    return checks;
}
function clampInt(v, min, max) {
    const n = Number(v);
    if (!Number.isInteger(n))
        throw new UsageError(`--limit must be an integer, got: ${v}`);
    return Math.min(max, Math.max(min, n));
}
async function runBybit(args) {
    const sub = args.positional[1] ?? "help";
    const flags = args.flags;
    if (sub === "key") {
        if (args.positional[2] !== "set") {
            throw new UsageError(`use: echo '{"apiKey":"…","apiSecret":"…"}' | nalog bybit key set`);
        }
        const raw = (await readStdin()).trim();
        if (!raw)
            throw new UsageError("pass JSON with apiKey and apiSecret on stdin");
        const parsed = parseJson(raw);
        if (typeof parsed.apiKey !== "string" || !parsed.apiKey.trim() ||
            typeof parsed.apiSecret !== "string" || !parsed.apiSecret.trim()) {
            throw new UsageError(`need JSON {"apiKey":"…","apiSecret":"…"} with non-empty strings`);
        }
        const path = saveBybitCreds({ apiKey: parsed.apiKey, apiSecret: parsed.apiSecret });
        out({ ok: true, path, mode: "600" });
        return EXIT.ok;
    }
    const info = resolveBybitCreds();
    if (!info.creds) {
        throw new ApiError(401, `Bybit key not found. Ask the human for a READ-ONLY key (Bybit → API Management) ` +
            `and pass: echo '{"apiKey":"…","apiSecret":"…"}' | nalog bybit key set ` +
            `(file ${keysFilePath()}, bybit section, mode 600). Or BYBIT_API_KEY + BYBIT_API_SECRET.`, EXIT.auth);
    }
    const creds = info.creds;
    const opts = { baseUrl: str(flags, "base-url") };
    if (sub === "doctor") {
        const keyInfo = await bybitGet("/v5/user/query-api", {}, creds, opts);
        let readOnlyOk = true;
        let reason = null;
        try {
            assertReadOnly(keyInfo);
        }
        catch (e) {
            readOnlyOk = false;
            reason = e instanceof Error ? e.message : String(e);
        }
        const warnings = [];
        if (info.source === "file" && info.mode && info.mode !== "600") {
            warnings.push(`mode of ${info.path}: ${info.mode}, need 600`);
        }
        out({
            ok: readOnlyOk && warnings.length === 0,
            readOnly: readOnlyOk,
            reason,
            key: { source: info.source, path: info.path, mode: info.mode },
            note: keyInfo.note ?? null,
            userID: keyInfo.userID ?? null,
            ipsBound: Array.isArray(keyInfo.ips) ? keyInfo.ips.length : 0,
            warnings,
        });
        if (!readOnlyOk)
            return EXIT.auth;
        return warnings.length === 0 ? EXIT.ok : EXIT.data;
    }
    if (sub === "trades" || sub === "deposits" || sub === "withdrawals") {
        const from = str(flags, "from");
        const to = str(flags, "to");
        if ((from && !to) || (!from && to)) {
            throw new UsageError("--from and --to must be set together (YYYY-MM-DD) or both omitted");
        }
        const maxPagesRaw = str(flags, "max-pages");
        let maxPages;
        if (maxPagesRaw !== undefined) {
            maxPages = Number(maxPagesRaw);
            if (!Number.isInteger(maxPages) || maxPages < 1)
                throw new UsageError("--max-pages must be an integer >= 1");
        }
        // the key must be read-only — check before any data request
        await preflightReadOnly(creds, opts);
        let windows = [{}];
        if (from && to) {
            const span = sub === "trades" ? TRADE_WINDOW_MS : ASSET_WINDOW_MS;
            windows = chunkWindows(parseDate(from), parseDate(to), span);
        }
        const path = sub === "trades" ? "/v5/execution/list"
            : sub === "deposits" ? "/v5/asset/deposit/query-record"
                : "/v5/asset/withdraw/query-record";
        const rows = [];
        let pages = 0;
        let truncated = false;
        for (const w of windows) {
            const params = { ...w };
            if (sub === "trades") {
                params.category = assertCategory(str(flags, "category") ?? "spot");
                const symbol = str(flags, "symbol");
                if (symbol)
                    params.symbol = symbol.toUpperCase();
                const baseCoin = str(flags, "base-coin");
                if (baseCoin)
                    params.baseCoin = baseCoin.toUpperCase();
                const limit = str(flags, "limit");
                params.limit = limit ? clampInt(limit, 1, 100) : 100;
            }
            else {
                const coin = str(flags, "coin");
                if (coin)
                    params.coin = coin.toUpperCase();
                const limit = str(flags, "limit");
                params.limit = limit ? clampInt(limit, 1, 50) : 50;
                if (sub === "withdrawals") {
                    const wt = str(flags, "withdraw-type");
                    params.withdrawType = wt ? assertWithdrawType(wt) : 2;
                }
            }
            const res = await fetchAllRows(path, params, creds, { ...opts, maxPages });
            rows.push(...res.rows);
            pages += res.pages;
            truncated = truncated || res.truncated;
        }
        out({ source: "bybit", kind: sub, count: rows.length, pages, truncated, windows: windows.length, rows });
        return EXIT.ok;
    }
    throw new UsageError("commands: nalog bybit key set | doctor | trades | deposits | withdrawals");
}
async function runSafetrade(args) {
    const sub = args.positional[1] ?? "help";
    const flags = args.flags;
    if (sub === "key") {
        if (args.positional[2] !== "set") {
            throw new UsageError(`use: echo '{"apiKey":"…","apiSecret":"…"}' | nalog safetrade key set`);
        }
        const raw = (await readStdin()).trim();
        if (!raw)
            throw new UsageError("pass JSON with apiKey and apiSecret on stdin");
        const parsed = parseJson(raw);
        if (typeof parsed.apiKey !== "string" || !parsed.apiKey.trim() ||
            typeof parsed.apiSecret !== "string" || !parsed.apiSecret.trim()) {
            throw new UsageError(`need JSON {"apiKey":"…","apiSecret":"…"} with non-empty strings`);
        }
        const path = saveSafetradeCreds({ apiKey: parsed.apiKey, apiSecret: parsed.apiSecret });
        out({ ok: true, path, mode: "600" });
        return EXIT.ok;
    }
    const info = resolveSafetradeCreds();
    if (!info.creds) {
        throw new ApiError(401, `SafeTrade key not found. Ask the human to create a key (safe.trade → API settings, ` +
            `2FA required, minimal permissions + IP whitelist) and pass: echo '{"apiKey":"…","apiSecret":"…"}' | nalog safetrade key set ` +
            `(file ${keysFilePath()}, safetrade section, mode 600). Or SAFETRADE_API_KEY + SAFETRADE_API_SECRET.`, EXIT.auth);
    }
    const creds = info.creds;
    const opts = { baseUrl: str(flags, "base-url") };
    if (sub === "doctor") {
        const me = await safetradeGet("/trade/account/members/me", {}, creds, opts);
        const warnings = [];
        if (info.source === "file" && info.mode && info.mode !== "600") {
            warnings.push(`mode of ${info.path}: ${info.mode}, need 600`);
        }
        out({
            ok: warnings.length === 0,
            key: { source: info.source, path: info.path, mode: info.mode },
            me,
            readOnlyNote: "SafeTrade has no key-permissions endpoint; read-only is guaranteed by the GET allowlist in code. " +
                "Ask the human for a key with minimal permissions and an IP whitelist.",
            warnings,
        });
        return warnings.length === 0 ? EXIT.ok : EXIT.data;
    }
    if (sub === "trades" || sub === "deposits" || sub === "withdrawals") {
        const range = timeRange(str(flags, "from"), str(flags, "to"));
        const maxPagesRaw = str(flags, "max-pages");
        let maxPages;
        if (maxPagesRaw !== undefined) {
            maxPages = Number(maxPagesRaw);
            if (!Number.isInteger(maxPages) || maxPages < 1)
                throw new UsageError("--max-pages must be an integer >= 1");
        }
        const limitRaw = str(flags, "limit");
        const limit = limitRaw ? clampInt(limitRaw, 1, 100) : 100;
        const params = { ...range };
        let path;
        if (sub === "trades") {
            path = "/trade/market/trades";
            const market = str(flags, "market");
            if (market)
                params.market = market.toLowerCase();
            const side = str(flags, "side");
            if (side)
                params.side = assertSide(side);
        }
        else if (sub === "deposits") {
            path = "/trade/account/deposits";
            const coin = str(flags, "coin");
            if (coin)
                params.currency = coin.toLowerCase();
            const status = str(flags, "status");
            if (status)
                params.status = status;
        }
        else {
            path = "/trade/account/withdraws";
            const coin = str(flags, "coin");
            if (coin)
                params.currency = coin.toLowerCase();
            const type = str(flags, "type");
            if (type)
                params.type = assertSafetradeType(type);
            const status = str(flags, "status");
            if (status)
                params.status = status;
        }
        const res = await fetchAllPages(path, params, creds, { ...opts, limit, maxPages });
        out({ source: "safetrade", kind: sub, count: res.rows.length, pages: res.pages, truncated: res.truncated, rows: res.rows });
        return EXIT.ok;
    }
    throw new UsageError("commands: nalog safetrade key set | doctor | trades | deposits | withdrawals");
}
async function runOurbit(args) {
    const sub = args.positional[1] ?? "help";
    const flags = args.flags;
    if (sub === "key") {
        if (args.positional[2] !== "set") {
            throw new UsageError(`use: echo '{"apiKey":"…","apiSecret":"…"}' | nalog ourbit key set`);
        }
        const raw = (await readStdin()).trim();
        if (!raw)
            throw new UsageError("pass JSON with apiKey and apiSecret on stdin");
        const parsed = parseJson(raw);
        if (typeof parsed.apiKey !== "string" || !parsed.apiKey.trim() ||
            typeof parsed.apiSecret !== "string" || !parsed.apiSecret.trim()) {
            throw new UsageError(`need JSON {"apiKey":"…","apiSecret":"…"} with non-empty strings`);
        }
        const path = saveOurbitCreds({ apiKey: parsed.apiKey, apiSecret: parsed.apiSecret });
        out({ ok: true, path, mode: "600" });
        return EXIT.ok;
    }
    const info = resolveOurbitCreds();
    if (!info.creds) {
        throw new ApiError(401, `Ourbit key not found. Ask the human to create a key at https://www.ourbit.com/user/openapi ` +
            `with read scopes, and pass: echo '{"apiKey":"…","apiSecret":"…"}' | nalog ourbit key set ` +
            `(file ${keysFilePath()}, ourbit section, mode 600). Or OURBIT_API_KEY + OURBIT_API_SECRET.`, EXIT.auth);
    }
    const creds = info.creds;
    const opts = { baseUrl: str(flags, "base-url") };
    if (sub === "doctor") {
        const probes = await probeEndpoints(creds, opts);
        const warnings = [];
        if (info.source === "file" && info.mode && info.mode !== "600") {
            warnings.push(`mode of ${info.path}: ${info.mode}, need 600`);
        }
        const denied = probes.filter((p) => !p.ok);
        out({
            ok: denied.length === 0 && warnings.length === 0,
            key: { source: info.source, path: info.path, mode: info.mode },
            endpoints: probes,
            readOnlyNote: "Read-only is guaranteed by the GET allowlist in code: there is no POST path. " +
                "A key scope that is missing shows up as code 700007 on that endpoint.",
            warnings,
        });
        return denied.length === 0 && warnings.length === 0 ? EXIT.ok : EXIT.data;
    }
    if (sub === "account" || sub === "deposits" || sub === "withdrawals") {
        // Implemented and tested, but switched off: the key has no permission for
        // these endpoints (700007) and Ourbit does not allow changing key scopes now.
        // Failing here, before the network, keeps the agent from retrying a guaranteed failure.
        const pathMap = {
            account: "/api/v3/account",
            deposits: "/api/v3/capital/deposit/hisrec",
            withdrawals: "/api/v3/capital/withdraw/history",
        };
        throw new UsageError(`nalog ourbit ${sub} is disabled: ${pathMap[sub]} needs a key scope the current key does not have ` +
            `(Ourbit returns 700007, and key scopes cannot be changed right now). ` +
            `Use: nalog ourbit trades | doctor. Re-enable in integrations/ourbit/ourbit.ts once the key is fixed.`);
    }
    if (sub === "trades") {
        const range = ourbitTimeRange(str(flags, "from"), str(flags, "to"));
        const maxPagesRaw = str(flags, "max-pages");
        let maxPages;
        if (maxPagesRaw !== undefined) {
            maxPages = Number(maxPagesRaw);
            if (!Number.isInteger(maxPages) || maxPages < 1)
                throw new UsageError("--max-pages must be an integer >= 1");
        }
        const limitRaw = str(flags, "limit");
        const limit = limitRaw ? clampInt(limitRaw, 1, 100) : 100;
        const params = { ...range };
        const path = "/api/v3/myTrades";
        const symbol = str(flags, "symbol") ?? str(flags, "market");
        if (symbol)
            params.symbol = symbol.toUpperCase();
        const res = await ourbitFetchAllPages(path, params, creds, { ...opts, limit, maxPages });
        out({ source: "ourbit", kind: sub, count: res.rows.length, pages: res.pages, truncated: res.truncated, rows: res.rows });
        return EXIT.ok;
    }
    throw new UsageError("commands: nalog ourbit key set | doctor | trades");
}
async function runAnkr(args) {
    const sub = args.positional[1] ?? "help";
    const flags = args.flags;
    if (sub === "key") {
        if (args.positional[2] !== "set") {
            throw new UsageError(`use: echo '{"apiKey":"…"}' | nalog ankr key set (an endpoint URL is also accepted)`);
        }
        const raw = (await readStdin()).trim();
        if (!raw)
            throw new UsageError("pass a key, an endpoint URL, or JSON {apiKey|endpoint} on stdin");
        let key;
        if (raw.startsWith("{")) {
            const parsed = parseJson(raw);
            const v = typeof parsed.apiKey === "string" && parsed.apiKey.trim() ? parsed.apiKey
                : typeof parsed.endpoint === "string" && parsed.endpoint.trim() ? parsed.endpoint : null;
            if (!v)
                throw new UsageError(`need JSON {"apiKey":"…"} or {"endpoint":"https://rpc.ankr.com/…/<key>"}`);
            key = extractAnkrKey(v);
        }
        else {
            key = extractAnkrKey(raw);
        }
        const path = saveAnkrKey(key);
        out({ ok: true, path, mode: "600" });
        return EXIT.ok;
    }
    const info = resolveAnkrKey();
    if (!info.key) {
        throw new ApiError(401, `Ankr API key not found. Create a free key at https://www.ankr.com/rpc/ and pass: ` +
            `echo '{"apiKey":"…"}' | nalog ankr key set (file ${keysFilePath()}, ankr section, mode 600). Or ANKR_API_KEY.`, EXIT.auth);
    }
    const apiKey = info.key;
    const chain = str(flags, "chain") ?? DEFAULT_CHAIN;
    const tierRaw = str(flags, "tier");
    let tier = 0;
    if (tierRaw !== undefined) {
        tier = Number(tierRaw);
        if (![0, 1, 2].includes(tier))
            throw new UsageError("--tier: 0 | 1 | 2");
    }
    const opts = { baseUrl: str(flags, "base-url"), chain, tier };
    if (sub === "doctor") {
        const cid = await ankrCall("eth_chainId", [], apiKey, opts);
        const bn = await ankrCall("eth_blockNumber", [], apiKey, opts);
        const warnings = [];
        if (info.source === "file" && info.mode && info.mode !== "600") {
            warnings.push(`mode of ${info.path}: ${info.mode}, need 600`);
        }
        out({
            ok: warnings.length === 0,
            chain,
            chainId: Number(hexToBigInt(cid.result)),
            latestBlock: Number(hexToBigInt(bn.result)),
            tokenTier: bn.tokenTier,
            key: { source: info.source, path: info.path, mode: info.mode },
            warnings,
        });
        return warnings.length === 0 ? EXIT.ok : EXIT.data;
    }
    if (sub === "balance") {
        const address = str(flags, "address");
        if (!address)
            throw new UsageError("need --address 0x…");
        assertAddress(address);
        out(await getBalance(address, apiKey, { ...opts, native: flags.has("native"), token: str(flags, "token") }));
        return EXIT.ok;
    }
    if (sub === "tx") {
        const hash = str(flags, "hash") ?? args.positional[2];
        if (!hash)
            throw new UsageError("need a tx hash: nalog ankr tx 0x… (or --hash 0x…)");
        assertTxHash(hash);
        out(await getTransaction(hash, apiKey, opts));
        return EXIT.ok;
    }
    if (sub === "transfers") {
        const address = str(flags, "address");
        if (!address)
            throw new UsageError("need --address 0x…");
        assertAddress(address);
        const direction = (str(flags, "direction") ?? "in");
        const num = (name) => {
            const v = str(flags, name);
            if (v === undefined)
                return undefined;
            const n = Number(v);
            if (!Number.isInteger(n) || n < 0)
                throw new UsageError(`--${name} must be an integer >= 0`);
            return n;
        };
        out(await getTransfers(address, apiKey, {
            ...opts,
            token: str(flags, "token"),
            direction,
            fromBlock: num("from-block"),
            toBlock: num("to-block"),
            blocks: num("blocks"),
            maxChunks: num("max-chunks"),
        }));
        return EXIT.ok;
    }
    throw new UsageError("commands: nalog ankr key set | doctor | balance | transfers | tx");
}
function validateCallBody(body) {
    if (typeof body !== "object" || body === null) {
        throw new UsageError("body must be a JSON object");
    }
    return body;
}
run()
    .then((code) => {
    process.exitCode = code;
})
    .catch((err) => {
    if (err instanceof UnknownOutcomeError) {
        process.stderr.write(`${JSON.stringify({
            error: {
                message: err.message,
                exit: err.exit,
                idempotencyKey: err.idempotencyKey,
                next: "nalog retry",
            },
        }, null, 2)}\n`);
        process.exitCode = err.exit;
        return;
    }
    if (err instanceof ApiError) {
        process.stderr.write(`${JSON.stringify({ error: { message: err.message, code: err.code, status: err.status, exit: err.exit } }, null, 2)}\n`);
        process.exitCode = err.exit;
        return;
    }
    if (err instanceof UsageError) {
        process.stderr.write(`${JSON.stringify({ error: { message: err.message, exit: err.exit } }, null, 2)}\n`);
        process.exitCode = err.exit;
        return;
    }
    process.stderr.write(`${JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err), exit: EXIT.internal } }, null, 2)}\n`);
    process.exitCode = EXIT.internal;
});
