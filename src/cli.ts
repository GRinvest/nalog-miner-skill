#!/usr/bin/env node
/**
 * nalog — единственный способ для агента говорить с бухгалтерией.
 *
 * stdout: JSON (успех — ответ сервера, dry-run — что было бы отправлено).
 * stderr: JSON {error:{message,status,exit}}.
 * Код выхода: 0 успех · 2 данные/правило · 3 ключ · 4 лимит · 5 исход неизвестен · 6 ошибка вызова.
 */
import { readFileSync } from "node:fs";
import {
  KEY_PREFIX,
  baseUrl,
  keyFilePath,
  readPending,
  resolveKey,
  saveKey,
} from "./config.js";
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
        ` (файл ${keyFilePath()}, права 600). Либо задай NALOG_API_KEY.`,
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

const HELP = `nalog — учёт майнинга «Крипто Бухгалтерия» (https://nalogminer.ru)

Первый запуск:
  printf '%s' "$KEY" | nalog key set     # ключ в ~/.config/nalog/api.key (600), не в репо
  nalog doctor                          # ключ, версия API, подписка, граница закрытых периодов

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

Сбой и повтор:
  nalog pending                         # незавершённый запрос, если есть
  nalog retry                           # повтор с ТЕМ ЖЕ ключом: дубль не создастся

Прочее:
  nalog call GET /journal --query limit=5
  nalog add journal --json '...' --dry-run
  nalog version | help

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
        readFileSync(new URL("../package.json", import.meta.url), "utf8"),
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
          `ключ не найден: printf '%s' "$KEY" | nalog key set (файл ${keyFilePath()})`,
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

    default:
      throw new UsageError(`неизвестная команда «${cmd}». Запусти: nalog help`);
  }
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
