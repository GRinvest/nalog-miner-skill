#!/usr/bin/env node
/** Курс ЦБ на дату: node cbr-rate.mjs 2026-11-29 → {"date":…,"rate":…} */
import { createClient, ApiError } from "./lib/client.mjs";

const date = process.argv[2];
if (!date) {
  console.error("usage: node cbr-rate.mjs ГГГГ-ММ-ДД");
  process.exit(2);
}

try {
  const api = createClient();
  console.log(JSON.stringify(await api.get(`/cbr-rate?date=${encodeURIComponent(date)}`), null, 2));
} catch (e) {
  console.error(e instanceof ApiError ? `${e.status}: ${e.message}` : e.message);
  process.exit(1);
}
