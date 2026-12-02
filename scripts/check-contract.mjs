#!/usr/bin/env node
/**
 * Contract drift gate: snapshot api/openapi.json against live production.
 *
 * Run: npm run check:contract
 * Exit 0 — match; 1 — the server moved ahead, refresh the snapshot and the skill.
 * Do not edit the snapshot by hand: it is taken from /api/v1/openapi.json.
 */
import { readFileSync, writeFileSync } from "node:fs";

const base = (process.env.NALOG_API_URL || "https://nalogminer.ru/api/v1").replace(/\/+$/, "");
const snapshotPath = new URL("../api/openapi.json", import.meta.url);
const local = JSON.parse(readFileSync(snapshotPath, "utf8"));

const res = await fetch(`${base}/openapi.json`, { signal: AbortSignal.timeout(20_000) });
if (!res.ok) {
  console.error(`failed to fetch the contract: HTTP ${res.status}`);
  process.exit(1);
}
const live = await res.json();

const shape = (s) => JSON.stringify({ paths: s.paths, schemas: s.components?.schemas ?? {} });
const sameVersion = local.info?.version === live.info?.version;
const sameShape = shape(local) === shape(live);

if (sameVersion && sameShape) {
  console.log(`contract matches: ${live.info.version}, paths ${Object.keys(live.paths).length}`);
  process.exit(0);
}

if (process.argv.includes("--write")) {
  writeFileSync(snapshotPath, `${JSON.stringify(live, null, 2)}\n`);
  console.log(`snapshot updated to ${live.info.version}. Update api_version in SKILL.md and CHANGELOG.`);
  process.exit(0);
}

console.error(
  `DRIFT: snapshot ${local.info?.version}, server ${live.info?.version}; ` +
    `schemas ${sameShape ? "match" : "DIVERGED"}. Update: npm run check:contract -- --write`,
);
process.exit(1);
