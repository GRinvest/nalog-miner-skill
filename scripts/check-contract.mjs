#!/usr/bin/env node
/**
 *_GATE_ дрейфа контракта: снимок api/openapi.json против живого прода.
 *
 * Запуск: npm run check:contract
 * Код 0 — совпадает; 1 — сервер ушёл вперёд, снимок и навык надо обновить.
 * Снимок не правится руками: он снимается с /api/v1/openapi.json.
 */
import { readFileSync, writeFileSync } from "node:fs";

const base = (process.env.NALOG_API_URL || "https://nalogminer.ru/api/v1").replace(/\/+$/, "");
const snapshotPath = new URL("../api/openapi.json", import.meta.url);
const local = JSON.parse(readFileSync(snapshotPath, "utf8"));

const res = await fetch(`${base}/openapi.json`, { signal: AbortSignal.timeout(20_000) });
if (!res.ok) {
  console.error(`не удалось получить контракт: HTTP ${res.status}`);
  process.exit(1);
}
const live = await res.json();

const shape = (s) => JSON.stringify({ paths: s.paths, schemas: s.components?.schemas ?? {} });
const sameVersion = local.info?.version === live.info?.version;
const sameShape = shape(local) === shape(live);

if (sameVersion && sameShape) {
  console.log(`контракт совпадает: ${live.info.version}, путей ${Object.keys(live.paths).length}`);
  process.exit(0);
}

if (process.argv.includes("--write")) {
  writeFileSync(snapshotPath, `${JSON.stringify(live, null, 2)}\n`);
  console.log(`снимок обновлён до ${live.info.version}. Обнови api_version в SKILL.md и CHANGELOG.`);
  process.exit(0);
}

console.error(
  `ДРЕЙФ: снимок ${local.info?.version}, сервер ${live.info?.version}; ` +
    `схемы ${sameShape ? "совпадают" : "РАЗОШЛИСЬ"}. Обнови: npm run check:contract -- --write`,
);
process.exit(1);
