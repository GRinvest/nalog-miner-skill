#!/usr/bin/env node
/**
 * nalog — единственный способ для агента говорить с бухгалтерией.
 *
 * stdout: JSON (успех — ответ сервера, dry-run — что было бы отправлено).
 * stderr: JSON {error:{message,status,exit}}.
 * Код выхода: 0 успех · 2 данные/правило · 3 ключ · 4 лимит · 5 исход неизвестен · 6 ошибка вызова.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import {
  KEY_PREFIX,
  baseUrl,
  keysFilePath,
  listConfiguredServices,
  readPending,
  resolveAnkrKey,
  resolveBybitCreds,
  resolveKey,
  resolveSafetradeCreds,
  saveAnkrKey,
  saveBybitCreds,
  saveKey,
  saveSafetradeCreds,
} from "./config.js";
import {
  ASSET_WINDOW_MS,
  TRADE_WINDOW_MS,
  assertCategory,
  assertReadOnly,
  assertWithdrawType,
  bybitGet,
  chunkWindows,
  fetchAllRows,
  parseDate,
  preflightReadOnly,
  type KeyInfoResult,
} from "../integrations/bybit/bybit.js";
import {
  assertSide,
  assertWithdrawType as assertSafetradeType,
  fetchAllPages,
  safetradeGet,
  timeRange,
} from "../integrations/safetrade/safetrade.js";
import {
  ankrCall,
  assertAddress,
  extractAnkrKey,
  getBalance,
  getTransfers,
  hexToBigInt,
  DEFAULT_CHAIN,
} from "../integrations/ankr/ankr.js";
import {
  apiVersion,
  assertMethod,
  parseId,
  resource,
  resourceNames,
  validateDraft,
} from "./contract.js";
import { createClient, type Method } from "./client.js";
import { ApiError, EXIT, UnknownOutcomeError, UsageError } from "./errors.js";

type Flags = Map<string, string | boolean>;

interface Args {
  positional: string[];
  flags: Flags;
  query: Record<string, string>;
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags: Flags = new Map();
  const query: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === undefined) continue;
    if (a.startsWith("--")) {
      const name = a.slice(2);
      const next = argv[i + 1];
      const value = next !== undefined && !next.startsWith("--") ? next : true;
      if (value !== true) i++;
      if (name === "query" && typeof value === "string") {
        const eq = value.indexOf("=");
        if (eq < 1) throw new UsageError(`--query ожидает вид ключ=значение, получено: ${value}`);
        query[value.slice(0, eq)] = value.slice(eq + 1);
      } else {
        flags.set(name, value);
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags, query };
}

function str(flags: Flags, name: string): string | undefined {
  const v = flags.get(name);
  return typeof v === "string" ? v : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new UsageError(`невалидный JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

async function readBody(flags: Flags): Promise<unknown> {
  const inline = str(flags, "json");
  if (inline !== undefined) return parseJson(inline);
  const file = str(flags, "file");
  if (file !== undefined) return parseJson(readFileSync(file, "utf8"));
  const piped = await readStdin();
  if (!piped.trim()) {
    throw new UsageError("нужно тело запроса: --json '<json>' | --file путь | JSON в stdin");
  }
  return parseJson(piped);
}

function out(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function client(flags: Flags) {
  const info = resolveKey();
  if (!info.key) {
    throw new ApiError(
      401,
      `ключ не найден. Создай его в кабинете (Настройки → API) и положи: printf '%s' "$KEY" | nalog key set` +
        ` (файл ${keysFilePath()}, секция nalog, права 600). Либо задай NALOG_API_KEY.`,
      EXIT.auth,
    );
  }
  return createClient({ key: info.key, baseUrl: baseUrl(str(flags, "base-url")) });
}

function listQuery(args: Args): Record<string, string | number | undefined> {
  const q: Record<string, string | number | undefined> = { ...args.query };
  const limit = str(args.flags, "limit");
  const offset = str(args.flags, "offset");
  if (limit !== undefined) q.limit = limit;
  if (offset !== undefined) q.offset = offset;
  return q;
}

const ATTACHMENT_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

function mimeOf(path: string): string {
  const dot = path.lastIndexOf(".");
  const ext = dot >= 0 ? path.slice(dot).toLowerCase() : "";
  const mime = ATTACHMENT_MIME[ext];
  if (!mime) throw new UsageError(`неизвестное расширение «${ext}»: допустимы pdf, png, jpg, jpeg, webp, gif, mp4, webm`);
  return mime;
}

/** Цель вложения: журнал (только fiat проверит сервер) или показание счётчика. */
function attachmentTarget(flags: Flags): { path: string; query?: Record<string, string> } {
  const journal = str(flags, "journal");
  const meter = str(flags, "meter");
  if (journal !== undefined && meter !== undefined) throw new UsageError("выбери одно: --journal ID или --meter ID");
  if (journal !== undefined) return { path: `/journal/${parseId(journal)}/attachments` };
  if (meter !== undefined) {
    const year = str(flags, "year");
    const month = str(flags, "month");
    if (year === undefined || month === undefined) throw new UsageError("--meter требует --year и --month");
    return { path: `/meters/${parseId(meter)}/attachments`, query: { year, month } };
  }
  throw new UsageError("нужен --journal ID или --meter ID --year Y --month M");
}

const HELP = `nalog — учёт майнинга «Крипто Бухгалтерия» (https://nalogminer.ru)

Первый запуск:
  printf '%s' "$KEY" | nalog key set     # ключ в ~/.config/nalog/keys.json (секция nalog, 600), не в репо
  nalog doctor                          # ключ, версия API, подписка, граница закрытых периодов
  nalog keys                            # какие сервисы настроены (без значений ключей)

Чтение:
  nalog me | balances | periods
  nalog cbr-rate 2026-12-01
  nalog list journal --query type=mining --query year=2026 --limit 50
  nalog list assets|pools|services|wallets|banks|meters|power
  nalog get journal 42

Запись (Idempotency-Key генерируется сам):
  nalog add journal --json '{"opDate":"2026-12-01","type":"mining",...}'
  echo '{"ticker":"PEARL","fullName":"Pearl","network":"PEARL"}' | nalog add assets
  nalog update journal 42 --file draft.json
  nalog delete journal 42 --yes         # только по явной просьбе человека
  nalog archive 3 | nalog restore 3     # счётчик

Вложения (только показания счётчика и вывод в фиат; PDF/фото/видео до 10 МБ, 5 на запись):
  nalog attach --journal 42 --file чек.pdf        # чек к продаже за рубли
  nalog attach --meter 3 --year 2026 --month 12 --file табло.png
  nalog attachments --journal 42                  # список вложений
  nalog attachment-file --id 7 --out чек.pdf      # скачать файл
  nalog attachment-delete --id 7 --yes            # только по явной просьбе человека

Сбой и повтор:
  nalog pending                         # незавершённый запрос, если есть
  nalog retry                           # повтор с ТЕМ ЖЕ ключом: дубль не создастся

Bybit (только чтение, ключ строго read-only; подробности: integrations/bybit/README.md):
  echo '{"apiKey":"…","apiSecret":"…"}' | nalog bybit key set   # keys.json, секция bybit (600)
  nalog bybit doctor                      # проверка: ключ read-only, без прав записи
  nalog bybit trades --category spot --from 2026-11-01 --to 2026-11-30
  nalog bybit deposits --coin USDT --from 2026-11-01 --to 2026-11-30
  nalog bybit withdrawals --withdraw-type 2 --from 2026-11-01 --to 2026-11-30

SafeTrade (только чтение; подробности: integrations/safetrade/README.md):
  echo '{"apiKey":"***","apiSecret":"…"}' | nalog safetrade key set   # keys.json, секция safetrade (600)
  nalog safetrade doctor                    # проверка ключа (members/me)
  nalog safetrade trades --market btcusdt --from 2026-11-01 --to 2026-11-30
  nalog safetrade deposits --coin usdt --from 2026-11-01 --to 2026-11-30
  nalog safetrade withdrawals --type onchain --from 2026-11-01 --to 2026-11-30

Ankr RPC (блокчейн, только чтение; подробности: integrations/ankr/README.md):
  echo '{"apiKey":"…"}' | nalog ankr key set        # keys.json, секция ankr (600); ключ бесплатный: ankr.com/rpc
  nalog ankr doctor                               # chainId + последний блок (по умолчанию bsc)
  nalog ankr balance --address 0x… [--token 0x… | --native] [--chain bsc]
  nalog ankr transfers --address 0x… [--direction in|out|all] [--blocks N | --from-block N --to-block N]

Прочее:
  nalog call GET /journal --query limit=5
  nalog add journal --json '...' --dry-run
  nalog keys | version | help

Флаги: --json --file --query k=v --limit --offset --idem KEY --dry-run --base-url URL --yes
Коды выхода: 0 успех · 2 данные/правило · 3 ключ · 4 лимит · 5 исход неизвестен (nalog retry) · 6 ошибка вызова
Ресурсы: ${resourceNames().join(", ")}
`;

async function run(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args.positional[0] ?? "help";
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
      const pkg = JSON.parse(
        readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
      ) as { version?: string };
      out({ package: pkg.version ?? null, api: apiVersion() });
      return EXIT.ok;
    }

    case "key": {
      const sub = args.positional[1];
      if (sub !== "set") throw new UsageError("используй: printf '%s' \"$KEY\" | nalog key set");
      const raw = (await readStdin()).trim();
      if (!raw) throw new UsageError("передай ключ в stdin: printf '%s' \"$KEY\" | nalog key set");
      if (!raw.startsWith(KEY_PREFIX)) {
        throw new UsageError(`ключ должен начинаться с ${KEY_PREFIX} — возьми его в кабинете, не выдумывай`);
      }
      const path = saveKey(raw);
      out({ ok: true, path, mode: "600" });
      return EXIT.ok;
    }

    case "doctor": {
      const info = resolveKey();
      if (!info.key) {
        throw new ApiError(
          401,
          `ключ не найден: printf '%s' "$KEY" | nalog key set (файл ${keysFilePath()})`,
          EXIT.auth,
        );
      }
      const base = baseUrl(str(args.flags, "base-url"));
      const api = createClient({ key: info.key, baseUrl: base });
      let serverVersion: string | null = null;
      try {
        const res = await fetch(`${base}/openapi.json`, { signal: AbortSignal.timeout(15_000) });
        const body = (await res.json()) as { info?: { version?: string } };
        serverVersion = body.info?.version ?? null;
      } catch {
        serverVersion = null;
      }
      const me = await api.get("/me");
      const periods = await api.get("/periods");
      const skillVersion = apiVersion();
      const warnings: string[] = [];
      if (info.source === "file" && info.mode && info.mode !== "600") {
        warnings.push(`права на ${info.path}: ${info.mode}, нужно 600`);
      }
      if (!serverVersion) {
        warnings.push("не удалось прочитать /openapi.json — версия сервера неизвестна");
      } else if (serverVersion !== skillVersion) {
        warnings.push(
          `на сервере API ${serverVersion}, навык знает ${skillVersion} — обнови навык из репозитория`,
        );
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
        throw new UsageError("нужна дата в виде ГГГГ-ММ-ДД: nalog cbr-rate 2026-12-01");
      }
      out(await client(args.flags).get("/cbr-rate", { query: { date } }));
      return EXIT.ok;
    }

    case "list": {
      const name = args.positional[1];
      if (!name) throw new UsageError(`укажи ресурс: ${resourceNames().join(", ")}`);
      const r = assertMethod(name, "GET");
      out(await client(args.flags).get(r.path, { query: listQuery(args) }));
      return EXIT.ok;
    }

    case "get": {
      const name = args.positional[1];
      if (!name) throw new UsageError(`укажи ресурс: ${resourceNames().join(", ")}`);
      const r = assertMethod(name, "GET");
      if (!r.id) throw new UsageError(`у ресурса «${name}» нет чтения по id — используй nalog list ${name}`);
      const id = parseId(args.positional[2]);
      out(await client(args.flags).get(`${r.path}/${id}`));
      return EXIT.ok;
    }

    case "add": {
      const name = args.positional[1];
      if (!name) throw new UsageError(`укажи ресурс: ${resourceNames().join(", ")}`);
      const r = assertMethod(name, "POST");
      const body = validateDraft(name, await readBody(args.flags));
      out(await client(args.flags).post(r.path, { body, dryRun, idempotencyKey: idem }));
      return EXIT.ok;
    }

    case "update": {
      const name = args.positional[1];
      if (!name) throw new UsageError(`укажи ресурс: ${resourceNames().join(", ")}`);
      const r = assertMethod(name, "PUT");
      const id = parseId(args.positional[2]);
      const body = validateDraft(name, await readBody(args.flags));
      out(await client(args.flags).put(`${r.path}/${id}`, { body, dryRun, idempotencyKey: idem }));
      return EXIT.ok;
    }

    case "delete": {
      const name = args.positional[1];
      if (!name) throw new UsageError(`укажи ресурс: ${resourceNames().join(", ")}`);
      const r = assertMethod(name, "DELETE");
      const id = parseId(args.positional[2]);
      if (!args.flags.has("yes")) {
        throw new UsageError("удаление требует --yes: удаляй только по явной просьбе человека");
      }
      out(await client(args.flags).del(`${r.path}/${id}`, { dryRun, idempotencyKey: idem }));
      return EXIT.ok;
    }

    case "archive":
    case "restore": {
      const id = parseId(args.positional[1]);
      out(
        await client(args.flags).post(`/meters/${id}/${cmd}`, { dryRun, idempotencyKey: idem }),
      );
      return EXIT.ok;
    }

    case "attach": {
      const file = str(args.flags, "file");
      if (!file) throw new UsageError("нужен --file путь к PDF/фото");
      const target = attachmentTarget(args.flags);
      let buf: Buffer;
      try {
        buf = readFileSync(file);
      } catch {
        throw new UsageError(`не удалось прочитать файл: ${file}`);
      }
      if (buf.length === 0) throw new UsageError("пустой файл");
      if (buf.length > 10_000_000) throw new UsageError("файл больше 10 МБ");
      const mime = mimeOf(file);
      const name = str(args.flags, "name") ?? basename(file);
      const body = { name, mime, dataUrl: `data:${mime};base64,${buf.toString("base64")}` };
      out(await client(args.flags).post(target.path, { body, query: target.query, dryRun, idempotencyKey: idem }));
      return EXIT.ok;
    }

    case "attachments": {
      const target = attachmentTarget(args.flags);
      out(await client(args.flags).get(target.path, { query: target.query }));
      return EXIT.ok;
    }

    case "attachment-file": {
      const id = parseId(str(args.flags, "id"));
      const outPath = str(args.flags, "out");
      if (!outPath) throw new UsageError("нужен --out путь для сохранения файла");
      const { bytes, contentType } = await client(args.flags).download(`/attachments/${id}/file`);
      writeFileSync(outPath, bytes);
      out({ ok: true, path: outPath, size: bytes.length, contentType });
      return EXIT.ok;
    }

    case "attachment-delete": {
      const id = parseId(str(args.flags, "id"));
      if (!args.flags.has("yes")) {
        throw new UsageError("удаление требует --yes: удаляй только по явной просьбе человека");
      }
      out(await client(args.flags).del(`/attachments/${id}`, { dryRun, idempotencyKey: idem }));
      return EXIT.ok;
    }

    case "pending": {
      out(readPending() ?? { pending: null });
      return EXIT.ok;
    }

    case "retry": {
      const p = readPending();
      if (!p) {
        out({ ok: true, pending: null, message: "незавершённых запросов нет" });
        return EXIT.ok;
      }
      const result = await client(args.flags).call(p.method as Method, p.path, {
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
        throw new UsageError("вид: nalog call GET /journal --query limit=5");
      }
      const body =
        method === "GET" ? undefined : validateCallBody(await readBody(args.flags));
      out(
        await client(args.flags).call(method as Method, path, {
          body,
          query: listQuery(args),
          dryRun,
          idempotencyKey: idem,
        }),
      );
      return EXIT.ok;
    }

    case "keys": {
      out({ file: keysFilePath(), services: listConfiguredServices() });
      return EXIT.ok;
    }

    case "bybit":
      return runBybit(args);

    case "safetrade":
      return runSafetrade(args);

    case "ankr":
      return runAnkr(args);

    default:
      throw new UsageError(`неизвестная команда «${cmd}». Запусти: nalog help`);
  }
}

function clampInt(v: string, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isInteger(n)) throw new UsageError(`--limit должен быть целым, получено: ${v}`);
  return Math.min(max, Math.max(min, n));
}

async function runBybit(args: Args): Promise<number> {
  const sub = args.positional[1] ?? "help";
  const flags = args.flags;

  if (sub === "key") {
    if (args.positional[2] !== "set") {
      throw new UsageError(`используй: echo '{"apiKey":"…","apiSecret":"…"}' | nalog bybit key set`);
    }
    const raw = (await readStdin()).trim();
    if (!raw) throw new UsageError("передай JSON с apiKey и apiSecret в stdin");
    const parsed = parseJson(raw) as { apiKey?: unknown; apiSecret?: unknown };
    if (
      typeof parsed.apiKey !== "string" || !parsed.apiKey.trim() ||
      typeof parsed.apiSecret !== "string" || !parsed.apiSecret.trim()
    ) {
      throw new UsageError(`нужен JSON {"apiKey":"…","apiSecret":"…"} с непустыми строками`);
    }
    const path = saveBybitCreds({ apiKey: parsed.apiKey, apiSecret: parsed.apiSecret });
    out({ ok: true, path, mode: "600" });
    return EXIT.ok;
  }

  const info = resolveBybitCreds();
  if (!info.creds) {
    throw new ApiError(
      401,
      `ключ Bybit не найден. Попроси человека создать READ-ONLY ключ (Bybit → API Management, ` +
        `без прав торговли/вывода/переводов) и передай: echo '{"apiKey":"…","apiSecret":"…"}' | nalog bybit key set ` +
        `(файл ${keysFilePath()}, секция bybit, права 600). Либо BYBIT_API_KEY + BYBIT_API_SECRET.`,
      EXIT.auth,
    );
  }
  const creds = info.creds;
  const opts = { baseUrl: str(flags, "base-url") };

  if (sub === "doctor") {
    const keyInfo = await bybitGet<KeyInfoResult>("/v5/user/query-api", {}, creds, opts);
    let readOnlyOk = true;
    let reason: string | null = null;
    try {
      assertReadOnly(keyInfo);
    } catch (e) {
      readOnlyOk = false;
      reason = e instanceof Error ? e.message : String(e);
    }
    const warnings: string[] = [];
    if (info.source === "file" && info.mode && info.mode !== "600") {
      warnings.push(`права на ${info.path}: ${info.mode}, нужно 600`);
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
    if (!readOnlyOk) return EXIT.auth;
    return warnings.length === 0 ? EXIT.ok : EXIT.data;
  }

  if (sub === "trades" || sub === "deposits" || sub === "withdrawals") {
    const from = str(flags, "from");
    const to = str(flags, "to");
    if ((from && !to) || (!from && to)) {
      throw new UsageError("--from и --to задаются вместе (ГГГГ-ММ-ДД) либо оба опускаются");
    }
    const maxPagesRaw = str(flags, "max-pages");
    let maxPages: number | undefined;
    if (maxPagesRaw !== undefined) {
      maxPages = Number(maxPagesRaw);
      if (!Number.isInteger(maxPages) || maxPages < 1) throw new UsageError("--max-pages — целое >= 1");
    }
    // ключ обязан быть read-only — проверяем до любого запроса данных
    await preflightReadOnly(creds, opts);

    let windows: Array<{ startTime?: number; endTime?: number }> = [{}];
    if (from && to) {
      const span = sub === "trades" ? TRADE_WINDOW_MS : ASSET_WINDOW_MS;
      windows = chunkWindows(parseDate(from), parseDate(to), span);
    }

    const path =
      sub === "trades" ? "/v5/execution/list"
      : sub === "deposits" ? "/v5/asset/deposit/query-record"
      : "/v5/asset/withdraw/query-record";

    const rows: unknown[] = [];
    let pages = 0;
    let truncated = false;
    for (const w of windows) {
      const params: Record<string, string | number | undefined> = { ...w };
      if (sub === "trades") {
        params.category = assertCategory(str(flags, "category") ?? "spot");
        const symbol = str(flags, "symbol");
        if (symbol) params.symbol = symbol.toUpperCase();
        const baseCoin = str(flags, "base-coin");
        if (baseCoin) params.baseCoin = baseCoin.toUpperCase();
        const limit = str(flags, "limit");
        params.limit = limit ? clampInt(limit, 1, 100) : 100;
      } else {
        const coin = str(flags, "coin");
        if (coin) params.coin = coin.toUpperCase();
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

  throw new UsageError("команды: nalog bybit key set | doctor | trades | deposits | withdrawals");
}

async function runSafetrade(args: Args): Promise<number> {
  const sub = args.positional[1] ?? "help";
  const flags = args.flags;

  if (sub === "key") {
    if (args.positional[2] !== "set") {
      throw new UsageError(`используй: echo '{"apiKey":"***","apiSecret":"…"}' | nalog safetrade key set`);
    }
    const raw = (await readStdin()).trim();
    if (!raw) throw new UsageError("передай JSON с apiKey и apiSecret в stdin");
    const parsed = parseJson(raw) as { apiKey?: unknown; apiSecret?: unknown };
    if (
      typeof parsed.apiKey !== "string" || !parsed.apiKey.trim() ||
      typeof parsed.apiSecret !== "string" || !parsed.apiSecret.trim()
    ) {
      throw new UsageError(`нужен JSON {"apiKey":"***","apiSecret":"…"} с непустыми строками`);
    }
    const path = saveSafetradeCreds({ apiKey: parsed.apiKey, apiSecret: parsed.apiSecret });
    out({ ok: true, path, mode: "600" });
    return EXIT.ok;
  }

  const info = resolveSafetradeCreds();
  if (!info.creds) {
    throw new ApiError(
      401,
      `ключ SafeTrade не найден. Попроси человека создать ключ (safe.trade → настройки API, ` +
        `нужен 2FA, минимальные права + IP-whitelist) и передай: echo '{"apiKey":"***","apiSecret":"…"}' | nalog safetrade key set ` +
        `(файл ${keysFilePath()}, секция safetrade, права 600). Либо SAFETRADE_API_KEY + SAFETRADE_API_SECRET.`,
      EXIT.auth,
    );
  }
  const creds = info.creds;
  const opts = { baseUrl: str(flags, "base-url") };

  if (sub === "doctor") {
    const me = await safetradeGet<Record<string, unknown>>("/trade/account/members/me", {}, creds, opts);
    const warnings: string[] = [];
    if (info.source === "file" && info.mode && info.mode !== "600") {
      warnings.push(`права на ${info.path}: ${info.mode}, нужно 600`);
    }
    out({
      ok: warnings.length === 0,
      key: { source: info.source, path: info.path, mode: info.mode },
      me,
      readOnlyNote:
        "У SafeTrade нет эндпоинта прав ключа; read-only гарантируется белым списком GET в коде. " +
        "Проси у человека ключ с минимальными правами и IP-whitelist.",
      warnings,
    });
    return warnings.length === 0 ? EXIT.ok : EXIT.data;
  }

  if (sub === "trades" || sub === "deposits" || sub === "withdrawals") {
    const range = timeRange(str(flags, "from"), str(flags, "to"));
    const maxPagesRaw = str(flags, "max-pages");
    let maxPages: number | undefined;
    if (maxPagesRaw !== undefined) {
      maxPages = Number(maxPagesRaw);
      if (!Number.isInteger(maxPages) || maxPages < 1) throw new UsageError("--max-pages — целое >= 1");
    }
    const limitRaw = str(flags, "limit");
    const limit = limitRaw ? clampInt(limitRaw, 1, 100) : 100;
    const params: Record<string, string | number | undefined> = { ...range };
    let path: string;
    if (sub === "trades") {
      path = "/trade/market/trades";
      const market = str(flags, "market");
      if (market) params.market = market.toLowerCase();
      const side = str(flags, "side");
      if (side) params.side = assertSide(side);
    } else if (sub === "deposits") {
      path = "/trade/account/deposits";
      const coin = str(flags, "coin");
      if (coin) params.currency = coin.toLowerCase();
      const status = str(flags, "status");
      if (status) params.status = status;
    } else {
      path = "/trade/account/withdraws";
      const coin = str(flags, "coin");
      if (coin) params.currency = coin.toLowerCase();
      const type = str(flags, "type");
      if (type) params.type = assertSafetradeType(type);
      const status = str(flags, "status");
      if (status) params.status = status;
    }
    const res = await fetchAllPages(path, params, creds, { ...opts, limit, maxPages });
    out({ source: "safetrade", kind: sub, count: res.rows.length, pages: res.pages, truncated: res.truncated, rows: res.rows });
    return EXIT.ok;
  }

  throw new UsageError("команды: nalog safetrade key set | doctor | trades | deposits | withdrawals");
}

async function runAnkr(args: Args): Promise<number> {
  const sub = args.positional[1] ?? "help";
  const flags = args.flags;

  if (sub === "key") {
    if (args.positional[2] !== "set") {
      throw new UsageError(`используй: echo '{"apiKey":"…"}' | nalog ankr key set (можно эндпоинт-URL)`);
    }
    const raw = (await readStdin()).trim();
    if (!raw) throw new UsageError("передай ключ, эндпоинт-URL или JSON {apiKey|endpoint} в stdin");
    let key: string;
    if (raw.startsWith("{")) {
      const parsed = parseJson(raw) as { apiKey?: unknown; endpoint?: unknown };
      const v = typeof parsed.apiKey === "string" && parsed.apiKey.trim() ? parsed.apiKey
        : typeof parsed.endpoint === "string" && parsed.endpoint.trim() ? parsed.endpoint : null;
      if (!v) throw new UsageError(`нужен JSON {"apiKey":"…"} или {"endpoint":"https://rpc.ankr.com/…/<key>"}`);
      key = extractAnkrKey(v);
    } else {
      key = extractAnkrKey(raw);
    }
    const path = saveAnkrKey(key);
    out({ ok: true, path, mode: "600" });
    return EXIT.ok;
  }

  const info = resolveAnkrKey();
  if (!info.key) {
    throw new ApiError(
      401,
      `Ankr API-ключ не найден. Создай бесплатный на https://www.ankr.com/rpc/ и передай: ` +
        `echo '{"apiKey":"…"}' | nalog ankr key set (файл ${keysFilePath()}, секция ankr, права 600). Либо ANKR_API_KEY.`,
      EXIT.auth,
    );
  }
  const apiKey = info.key;
  const chain = str(flags, "chain") ?? DEFAULT_CHAIN;
  const tierRaw = str(flags, "tier");
  let tier = 0;
  if (tierRaw !== undefined) {
    tier = Number(tierRaw);
    if (![0, 1, 2].includes(tier)) throw new UsageError("--tier: 0 | 1 | 2");
  }
  const opts = { baseUrl: str(flags, "base-url"), chain, tier };

  if (sub === "doctor") {
    const cid = await ankrCall<string>("eth_chainId", [], apiKey, opts);
    const bn = await ankrCall<string>("eth_blockNumber", [], apiKey, opts);
    const warnings: string[] = [];
    if (info.source === "file" && info.mode && info.mode !== "600") {
      warnings.push(`права на ${info.path}: ${info.mode}, нужно 600`);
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
    if (!address) throw new UsageError("нужен --address 0x…");
    assertAddress(address);
    out(await getBalance(address, apiKey, { ...opts, native: flags.has("native"), token: str(flags, "token") }));
    return EXIT.ok;
  }

  if (sub === "transfers") {
    const address = str(flags, "address");
    if (!address) throw new UsageError("нужен --address 0x…");
    assertAddress(address);
    const direction = (str(flags, "direction") ?? "in") as "in" | "out" | "all";
    const num = (name: string): number | undefined => {
      const v = str(flags, name);
      if (v === undefined) return undefined;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0) throw new UsageError(`--${name} — целое >= 0`);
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

  throw new UsageError("команды: nalog ankr key set | doctor | balance | transfers");
}

function validateCallBody(body: unknown): unknown {
  if (typeof body !== "object" || body === null) {
    throw new UsageError("тело должно быть JSON-объектом");
  }
  return body;
}

run()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    if (err instanceof UnknownOutcomeError) {
      process.stderr.write(
        `${JSON.stringify(
          {
            error: {
              message: err.message,
              exit: err.exit,
              idempotencyKey: err.idempotencyKey,
              next: "nalog retry",
            },
          },
          null,
          2,
        )}\n`,
      );
      process.exitCode = err.exit;
      return;
    }
    if (err instanceof ApiError) {
      process.stderr.write(
        `${JSON.stringify({ error: { message: err.message, status: err.status, exit: err.exit } }, null, 2)}\n`,
      );
      process.exitCode = err.exit;
      return;
    }
    if (err instanceof UsageError) {
      process.stderr.write(
        `${JSON.stringify({ error: { message: err.message, exit: err.exit } }, null, 2)}\n`,
      );
      process.exitCode = err.exit;
      return;
    }
    process.stderr.write(
      `${JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err), exit: EXIT.internal } }, null, 2)}\n`,
    );
    process.exitCode = EXIT.internal;
  });
