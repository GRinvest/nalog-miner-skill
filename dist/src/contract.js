/**
 * The contract comes from api/openapi.json — a snapshot taken from production.
 * No hand-copied field lists: validation reads the schema, so a CLI-vs-API
 * mismatch is caught here, not in production.
 */
import { readFileSync } from "node:fs";
import { UsageError } from "./errors.js";
let cached = null;
export function spec() {
    if (!cached) {
        const url = new URL("../../api/openapi.json", import.meta.url);
        cached = JSON.parse(readFileSync(url, "utf8"));
    }
    return cached;
}
export function apiVersion() {
    return spec().info.version;
}
export const RESOURCES = {
    journal: { path: "/journal", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "JournalDraft" },
    assets: { path: "/assets", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "AssetDraft" },
    pools: { path: "/pools", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "PoolDraft" },
    services: { path: "/services", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "ServiceDraft" },
    wallets: { path: "/wallets", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "WalletDraft" },
    banks: { path: "/banks", id: false, methods: ["GET"] },
    meters: { path: "/meters", id: true, methods: ["GET", "POST", "PUT", "DELETE"], draft: "MeterDraft" },
    power: { path: "/power", id: false, methods: ["GET", "POST", "PUT"], draft: "PowerDraft" },
    tariffs: { path: "/tariffs", id: false, methods: ["GET", "POST"], draft: "TariffDraft" },
};
export function resourceNames() {
    return Object.keys(RESOURCES);
}
export function resource(name) {
    const r = RESOURCES[name];
    if (!r) {
        if (name === "periods") {
            throw new UsageError("periods is not a list resource. Use: nalog periods");
        }
        throw new UsageError(`unknown resource "${name}". Available: ${resourceNames().join(", ")}`);
    }
    return r;
}
function positiveDecimal(value, field) {
    if (typeof value !== "string" || !value.trim()) {
        throw new UsageError(`${field} is required and must be a string number`);
    }
    const n = Number(value.replace(",", "."));
    if (!Number.isFinite(n))
        throw new UsageError(`${field} must be a number`);
    return n;
}
function needId(value, field) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
        throw new UsageError(`${field} is required (integer id)`);
    }
}
/**
 * Rules the server enforces in prepareEntry and that do not need live catalogs.
 * Catalog membership (wallet belongs to service) still comes back as exit 2.
 * Swap txid is required only when sending from a wallet; without catalogs we
 * require it only if fromWalletId is set.
 */
export function assertJournalRules(body) {
    const type = String(body.type ?? "");
    const opDate = String(body.opDate ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(opDate)) {
        throw new UsageError("opDate must be YYYY-MM-DD");
    }
    if (!(positiveDecimal(body.quantity, "quantity") > 0)) {
        throw new UsageError("quantity must be greater than zero");
    }
    const tx = String(body.txid ?? "").trim();
    if (type === "mining") {
        if (!(positiveDecimal(body.rateUsdt, "rateUsdt") > 0)) {
            throw new UsageError("mining requires rateUsdt greater than zero");
        }
        if (!(positiveDecimal(body.rateCbr, "rateCbr") > 0)) {
            throw new UsageError("mining requires rateCbr greater than zero (nalog cbr-rate YYYY-MM-DD)");
        }
        if (!tx)
            throw new UsageError("mining requires txid — the payout txid goes into the tax report");
        needId(body.assetId, "assetId");
        needId(body.fromPoolId, "fromPoolId");
        needId(body.toServiceId, "toServiceId");
        needId(body.toWalletId, "toWalletId");
    }
    else if (type === "swap") {
        needId(body.assetId, "assetId");
        needId(body.toAssetId, "toAssetId");
        if (body.assetId === body.toAssetId) {
            throw new UsageError("swap assets must differ; the same asset is a transfer");
        }
        if (!(positiveDecimal(body.toQuantity, "toQuantity") > 0)) {
            throw new UsageError("toQuantity must be greater than zero");
        }
        needId(body.fromServiceId, "fromServiceId");
        if (body.fromWalletId != null && body.fromWalletId !== "" && !tx) {
            throw new UsageError("swap from a wallet requires txid");
        }
    }
    else if (type === "transfer") {
        needId(body.assetId, "assetId");
        needId(body.fromServiceId, "fromServiceId");
        needId(body.toServiceId, "toServiceId");
        needId(body.toWalletId, "toWalletId");
        if (!tx)
            throw new UsageError("transfer requires txid");
    }
    else if (type === "fiat") {
        needId(body.assetId, "assetId");
        needId(body.fromServiceId, "fromServiceId");
        needId(body.toBankId, "toBankId");
        if (!(positiveDecimal(body.rubReceived, "rubReceived") > 0)) {
            throw new UsageError("fiat requires rubReceived greater than zero");
        }
    }
}
export function assertMethod(name, method) {
    const r = resource(name);
    if (!r.methods.includes(method)) {
        throw new UsageError(`resource "${name}" does not support ${method}. Available: ${r.methods.join(", ")}`);
    }
    return r;
}
export function parseId(raw) {
    if (!raw || !/^\d+$/.test(raw) || Number(raw) < 1) {
        throw new UsageError(`need a numeric id (>0), got: ${raw ?? "nothing"}`);
    }
    return Number(raw);
}
/** Validates a body against the contract schema: required fields, types, enums, extra keys. */
export function validateDraft(resourceName, body) {
    const r = resource(resourceName);
    if (!r.draft)
        throw new UsageError(`resource "${resourceName}" does not accept a request body`);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
        throw new UsageError("body must be a JSON object");
    }
    const schema = spec().components.schemas[r.draft];
    if (!schema)
        throw new UsageError(`contract has no schema ${r.draft}`);
    const props = schema.properties ?? {};
    const input = body;
    const extra = Object.keys(input).filter((k) => !(k in props));
    if (extra.length > 0) {
        throw new UsageError(`unknown fields: ${extra.join(", ")}. Allowed: ${Object.keys(props).join(", ")}`);
    }
    const missing = (schema.required ?? []).filter((k) => {
        const v = input[k];
        return v === undefined || v === null || v === "";
    });
    if (missing.length > 0) {
        throw new UsageError(`missing required fields: ${missing.join(", ")}`);
    }
    for (const [k, v] of Object.entries(input)) {
        if (v === undefined || v === null)
            continue;
        const p = props[k];
        if (!p)
            continue;
        if (p.enum && !p.enum.includes(v)) {
            throw new UsageError(`field ${k}: allowed ${p.enum.join(" | ")}, got ${JSON.stringify(v)}`);
        }
        if (p.type === "string" && typeof v !== "string") {
            const hint = typeof v === "number" ? ' — amounts and quantities are strings, for example "32.5"' : "";
            throw new UsageError(`field ${k} must be a string${hint}`);
        }
        if (p.type === "integer" && (typeof v !== "number" || !Number.isInteger(v))) {
            throw new UsageError(`field ${k} must be an integer`);
        }
    }
    return input;
}
