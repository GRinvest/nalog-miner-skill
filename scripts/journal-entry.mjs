#!/usr/bin/env node
/**
 * Запись сделки из JSON на stdin: node journal-entry.mjs < entry.json
 * Идемпотентность берётся из client.mjs — повторный запуск создаст дубль,
 * поэтому при неизвестном исходе используйте одно и то же значение ключа вручную.
 */
import { createClient, ApiError } from "./lib/client.mjs";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);

let draft;
try {
  draft = JSON.parse(Buffer.concat(chunks).toString("utf8"));
} catch {
  console.error("stdin должен быть JSON-объектом сделки");
  process.exit(2);
}

try {
  const api = createClient();
  console.log(JSON.stringify(await api.post("/journal", draft), null, 2));
} catch (e) {
  console.error(e instanceof ApiError ? `${e.status}: ${e.message}` : e.message);
  process.exit(1);
}
