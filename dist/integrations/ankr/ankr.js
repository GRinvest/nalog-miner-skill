/**
 * Ankr RPC — chain integration. READ-ONLY.
 *
 * What it does: address balance (native and token), incoming and outgoing token
 * transfers (eth_getLogs on the Transfer event), a single transaction by hash
 * (eth_getTransactionByHash + eth_getTransactionReceipt, with its Transfer logs
 * decoded), block number, chainId.
 * Focus: BSC (BNB Smart Chain), USDT BEP20 — what arrived at the wallet after
 * an exchange withdrawal, and the current balance.
 *
 * What it cannot do: send transactions. Method allowlist (JSON-RPC is always
 * POST, so the filter is the method, not the HTTP verb): only eth_chainId,
 * eth_blockNumber, eth_getBalance, eth_call, eth_getLogs,
 * eth_getTransactionByHash, eth_getTransactionReceipt.
 * eth_sendRawTransaction / eth_sendTransaction / personal_* are absent.
 * The integration does NOT store a wallet private key and signs nothing —
 * an Ankr API key is not a wallet key, so this code cannot move funds.
 *
 * TORPC (https://www.ankr.com/docs/agentic-rpc/torpc/): response compression.
 * Request header Accept-Token-Tier: 0|1|2, response Token-Tier: <applied>.
 * The tier is not guaranteed (compression budget) — read the actual response header.
 * Default is tier 0 (raw JSON-RPC): getLogs is guaranteed to include
 * transactionHash/blockNumber, needed for the journal txid; Transfer is decoded
 * locally (topics/data). Tier 2 collapses logs and can drop fields — enable it
 * only after a live check of the response shape (--tier).
 *
 * A key is REQUIRED: Ankr public access is closed (-32000 Unauthorized).
 * Free key: https://www.ankr.com/rpc/. Endpoint: rpc.ankr.com/<chain>/<key>.
 *
 * No business logic: rates, FIFO, and taxes are computed by the accounting server.
 * This file is transport, ABI decoding, and block chunking only.
 */
import { ApiError, EXIT, UsageError } from "../../src/errors.js";
export const ANKR_BASE = "https://rpc.ankr.com";
export const DEFAULT_CHAIN = "bsc";
/** Canonical USDT (BEP20) on BSC. balance reads symbol()/decimals() from the contract as a self-check. */
export const USDT_BSC = "0x55d398326f99059fF775485246999027B3197955";
export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
/** Read-only method allowlist. Anything else is refused before the network. */
export const READ_METHODS = [
    "eth_chainId",
    "eth_blockNumber",
    "eth_getBalance",
    "eth_call",
    "eth_getLogs",
    "eth_getTransactionByHash",
    "eth_getTransactionReceipt",
];
const READ_SET = new Set(READ_METHODS);
const SEL_BALANCE_OF = "0x70a08231";
const SEL_DECIMALS = "0x313ce567";
const SEL_SYMBOL = "0x95d89b41";
export function ankrBaseUrl(override) {
    return (override || process.env.ANKR_RPC_URL || ANKR_BASE).replace(/\/+$/, "");
}
export function assertAddress(a) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(a)) {
        throw new UsageError(`address must be 0x + 40 hex, got: ${a}`);
    }
    return a;
}
export function assertChain(c) {
    if (!/^[a-z0-9-]{2,32}$/.test(c)) {
        throw new UsageError(`chain slug must look like bsc/eth/polygon, got: ${c}`);
    }
    return c;
}
/**
 * The Ankr dashboard hands out an endpoint URL with the key embedded
 * (rpc.ankr.com/multichain/<key>), not a bare key. Accept a URL or a bare key;
 * take the last path segment from a URL. The same key works on per-chain paths
 * rpc.ankr.com/<chain>/<key> (verified live).
 */
export function extractAnkrKey(raw) {
    const s = raw.trim();
    if (!s)
        throw new UsageError("empty Ankr key or endpoint");
    let candidate = s;
    if (/^https?:\/\//i.test(s)) {
        let u;
        try {
            u = new URL(s);
        }
        catch {
            throw new UsageError(`invalid URL: ${s.slice(0, 60)}`);
        }
        const seg = u.pathname.split("/").filter(Boolean).pop();
        if (!seg)
            throw new UsageError("URL has no key (the last path segment is empty)");
        candidate = seg;
    }
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(candidate)) {
        throw new UsageError("Ankr key: expected 16-128 chars [A-Za-z0-9_-], or an endpoint URL rpc.ankr.com/.../<key>");
    }
    return candidate;
}
function padAddress(a) {
    return "0x" + "0".repeat(24) + a.slice(2).toLowerCase();
}
export function hexToBigInt(h) {
    if (typeof h !== "string" || !/^0x[0-9a-fA-F]*$/.test(h)) {
        throw new UsageError(`expected hex, got: ${String(h).slice(0, 40)}`);
    }
    return h === "0x" ? 0n : BigInt(h);
}
/** Raw value (base units) to a decimal string using decimals. No rounding. */
export function toDecimalString(raw, decimals) {
    const neg = raw < 0n;
    const s = (neg ? -raw : raw).toString().padStart(decimals + 1, "0");
    const int = s.slice(0, s.length - decimals) || "0";
    const frac = decimals > 0 ? s.slice(s.length - decimals).replace(/0+$/, "") : "";
    return (neg ? "-" : "") + int + (frac ? "." + frac : "");
}
/** One JSON-RPC call of a read-only method, with TORPC negotiation and retries. */
export async function ankrCall(method, params, apiKey, opts = {}) {
    if (!READ_SET.has(method)) {
        throw new UsageError(`Ankr integration is read-only: method "${method}" is not allowed. ` +
            `Allowed: ${READ_METHODS.join(", ")}. This code cannot send transactions.`);
    }
    if (!apiKey || !apiKey.trim()) {
        throw new ApiError(401, "Ankr API key is not set. Create a free one at https://www.ankr.com/rpc/ and store it: echo '{\"apiKey\":\"…\"}' | nalog ankr key set", EXIT.auth);
    }
    const fetchImpl = opts.fetchImpl ?? fetch;
    const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    const maxAttempts = opts.maxAttempts ?? 3;
    const timeoutMs = opts.timeoutMs ?? 30_000;
    const chain = assertChain(opts.chain ?? DEFAULT_CHAIN);
    const tier = opts.tier ?? 0;
    const url = `${ankrBaseUrl(opts.baseUrl)}/${chain}/${apiKey.trim()}`;
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    let lastErr = "";
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        let res;
        try {
            const headers = { "content-type": "application/json", accept: "application/json" };
            if (tier > 0)
                headers["Accept-Token-Tier"] = String(tier);
            res = await fetchImpl(url, { method: "POST", headers, body, signal: AbortSignal.timeout(timeoutMs) });
        }
        catch (e) {
            lastErr = e instanceof Error ? e.message : String(e);
            if (attempt < maxAttempts) {
                await sleep(500 * attempt);
                continue;
            }
            throw new ApiError(0, `Ankr: network unavailable (${lastErr})`, EXIT.unknown);
        }
        if (res.status === 429 && attempt < maxAttempts) {
            const raw = Number(res.headers.get("retry-after") ?? "2");
            const wait = Number.isFinite(raw) ? Math.min(30, Math.max(1, raw)) : 2;
            await sleep(wait * 1000);
            continue;
        }
        if (res.status >= 500 && attempt < maxAttempts) {
            await sleep(500 * attempt);
            continue;
        }
        const tokenTier = res.headers.get("Token-Tier") ?? res.headers.get("token-tier");
        const text = await res.text();
        let data = null;
        try {
            data = text ? JSON.parse(text) : null;
        }
        catch {
            data = null;
        }
        if (!res.ok) {
            const msg = data?.error?.message ?? `HTTP ${res.status}`;
            if (res.status === 401 || res.status === 403)
                throw new ApiError(res.status, `Ankr: ${msg}`, EXIT.auth);
            if (res.status === 429)
                throw new ApiError(429, `Ankr: ${msg}`, EXIT.rate);
            throw new ApiError(res.status, `Ankr: ${msg}`, EXIT.internal);
        }
        if (data?.error) {
            const code = data.error.code ?? 0;
            const msg = data.error.message ?? "JSON-RPC error";
            if (/unauthorized|api key|authenticate/i.test(msg) || code === -32000 && /key/i.test(msg)) {
                throw new ApiError(401, `Ankr: ${msg}`, EXIT.auth);
            }
            if (code === -32601)
                throw new UsageError(`Ankr: method not supported: ${msg}`);
            if (code === -32602)
                throw new ApiError(400, `Ankr: invalid params: ${msg}`, EXIT.data);
            throw new ApiError(500, `Ankr: ${msg} (code ${code})`, EXIT.internal);
        }
        return { result: data?.result, tokenTier };
    }
    throw new ApiError(0, lastErr || "Ankr: request was not completed", EXIT.internal);
}
/** symbol()/decimals() of a contract. symbol is a dynamic string or bytes32. */
export async function tokenMeta(contract, apiKey, opts = {}) {
    assertAddress(contract);
    const dec = await ankrCall("eth_call", [{ to: contract, data: SEL_DECIMALS }, "latest"], apiKey, opts);
    const decimals = Number(hexToBigInt(dec.result));
    const sym = await ankrCall("eth_call", [{ to: contract, data: SEL_SYMBOL }, "latest"], apiKey, opts);
    return { contract, symbol: decodeSymbol(sym.result), decimals };
}
function decodeSymbol(hex) {
    if (!hex || hex === "0x")
        return "";
    const b = Buffer.from(hex.slice(2), "hex");
    if (b.length >= 64) {
        // dynamic string: offset(32) + length(32) + data
        const len = Number(BigInt("0x" + b.subarray(32, 64).toString("hex")));
        if (len > 0 && len <= 64 && b.length >= 64 + len)
            return b.subarray(64, 64 + len).toString("utf8");
    }
    // bytes32 fallback
    return b.subarray(0, 32).toString("utf8").replace(/\0+$/, "").trim();
}
export async function getBalance(address, apiKey, o = {}) {
    assertAddress(address);
    const chain = assertChain(o.chain ?? DEFAULT_CHAIN);
    const out = { chain, address };
    if (o.native) {
        const r = await ankrCall("eth_getBalance", [address, "latest"], apiKey, { ...o, chain });
        const raw = hexToBigInt(r.result);
        out.native = { symbol: chain === "bsc" ? "BNB" : "ETH", balance: toDecimalString(raw, 18), raw: raw.toString() };
    }
    else {
        const contract = o.token ?? USDT_BSC;
        const meta = await tokenMeta(contract, apiKey, { ...o, chain });
        const r = await ankrCall("eth_call", [{ to: contract, data: SEL_BALANCE_OF + padAddress(address).slice(2) }, "latest"], apiKey, { ...o, chain });
        const raw = hexToBigInt(r.result);
        out.token = { ...meta, balance: toDecimalString(raw, meta.decimals), raw: raw.toString() };
    }
    return out;
}
/** Normalize a Transfer log: raw shape (topics/data) or decoded TORPC args. */
export function normalizeTransfer(log, decimals) {
    const args = log.args;
    let from, to, valueRaw;
    if (args && typeof args === "object") {
        from = String(args.from ?? "");
        to = String(args.to ?? "");
        valueRaw = BigInt(String(args.value ?? "0"));
    }
    else {
        const topics = log.topics ?? [];
        from = topics[1] ? "0x" + topics[1].slice(-40) : "";
        to = topics[2] ? "0x" + topics[2].slice(-40) : "";
        const dataStr = String(log.data ?? "0x");
        valueRaw = dataStr.startsWith("0x") ? hexToBigInt(dataStr) : BigInt(dataStr || "0");
    }
    const txHash = (log.transactionHash ?? log.tx_hash ?? log.tx ?? null);
    const bnRaw = log.blockNumber ?? log.block_number ?? log.block ?? null;
    const liRaw = log.logIndex ?? log.log_index ?? log.tx_index ?? null;
    const contract = String(log.address ?? log.contract ?? "");
    return {
        from: from.toLowerCase(), to: to.toLowerCase(),
        value: valueRaw.toString(), valueDecimal: toDecimalString(valueRaw, decimals),
        contract: contract.toLowerCase(),
        txHash: txHash ? String(txHash) : null,
        blockNumber: bnRaw != null ? Number(typeof bnRaw === "string" && bnRaw.startsWith("0x") ? hexToBigInt(bnRaw) : bnRaw) : null,
        logIndex: liRaw != null ? Number(typeof liRaw === "string" && liRaw.startsWith("0x") ? hexToBigInt(liRaw) : liRaw) : null,
    };
}
const CHUNK_BLOCKS = 5000;
export async function getTransfers(address, apiKey, o = {}) {
    assertAddress(address);
    const chain = assertChain(o.chain ?? DEFAULT_CHAIN);
    const direction = o.direction ?? "in";
    if (!["in", "out", "all"].includes(direction))
        throw new UsageError("--direction: in | out | all");
    const contract = assertAddress(o.token ?? USDT_BSC);
    const meta = await tokenMeta(contract, apiKey, { ...o, chain });
    const latest = Number(hexToBigInt((await ankrCall("eth_blockNumber", [], apiKey, { ...o, chain })).result));
    let toBlock = o.toBlock ?? latest;
    let fromBlock = o.fromBlock ?? Math.max(0, toBlock - (o.blocks ?? 10000) + 1);
    if (o.fromBlock != null && o.toBlock == null)
        toBlock = latest;
    if (fromBlock > toBlock)
        throw new UsageError("--from-block is greater than --to-block");
    const maxChunks = o.maxChunks ?? 20;
    const topics = [TRANSFER_TOPIC];
    if (direction === "in") {
        topics.push(null);
        topics.push(padAddress(address));
    }
    else if (direction === "out") {
        topics.push(padAddress(address));
        topics.push(null);
    }
    else {
        topics.push(null);
        topics.push(null);
    }
    const rows = [];
    let chunks = 0;
    let truncated = false;
    for (let start = fromBlock; start <= toBlock; start += CHUNK_BLOCKS) {
        if (chunks >= maxChunks) {
            truncated = true;
            break;
        }
        const end = Math.min(start + CHUNK_BLOCKS - 1, toBlock);
        const params = [{ address: contract, topics, fromBlock: "0x" + start.toString(16), toBlock: "0x" + end.toString(16) }];
        const r = await ankrCall("eth_getLogs", params, apiKey, { ...o, chain });
        const logs = Array.isArray(r.result) ? r.result : [];
        for (const lg of logs) {
            const row = normalizeTransfer(lg, meta.decimals);
            if (direction === "all") {
                const a = address.toLowerCase();
                if (row.from !== a && row.to !== a)
                    continue;
            }
            rows.push(row);
        }
        chunks++;
    }
    return { chain, address, token: meta, direction, count: rows.length, chunks, truncated, rows };
}
/* ------------------------------------------------------------------ */
/* Single transaction by hash                                          */
/* ------------------------------------------------------------------ */
/** A 32-byte tx hash, 0x + 64 hex. Lowercased; anything else is a usage error. */
export function assertTxHash(h) {
    const v = String(h ?? "").trim().toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(v)) {
        throw new UsageError(`tx hash must be 0x + 64 hex, got: ${String(h ?? "").slice(0, 80)}`);
    }
    return v;
}
function hexNum(v) {
    if (v == null)
        return null;
    if (typeof v === "number")
        return Number.isFinite(v) ? v : null;
    const s = String(v);
    if (s.startsWith("0x")) {
        try {
            return Number(hexToBigInt(s));
        }
        catch {
            return null;
        }
    }
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
}
function hexStr(v) {
    if (v == null)
        return null;
    if (typeof v === "string" && v.startsWith("0x")) {
        try {
            return hexToBigInt(v).toString();
        }
        catch {
            return null;
        }
    }
    const n = Number(v);
    return Number.isFinite(n) ? String(Math.trunc(n)) : null;
}
/**
 * A single transaction by hash: header fields, receipt status, the fee, and every
 * ERC-20/BEP-20 Transfer emitted by it with from/to/amount decoded.
 * A missing hash returns found:false — that is not an error.
 */
export async function getTransaction(txHash, apiKey, o = {}) {
    const hash = assertTxHash(txHash);
    const chain = assertChain(o.chain ?? DEFAULT_CHAIN);
    const txRes = await ankrCall("eth_getTransactionByHash", [hash], apiKey, { ...o, chain });
    const tx = (txRes.result ?? null);
    const out = {
        chain, hash, found: false,
        blockNumber: null, blockHash: null, from: null, to: null,
        valueRaw: null, valueNative: null, nonce: null,
        status: null, gasUsed: null, gasPrice: null, feeNative: null,
        methodId: null, transfers: [],
    };
    if (!tx)
        return out;
    out.found = true;
    out.blockNumber = hexNum(tx.blockNumber);
    out.blockHash = tx.blockHash != null ? String(tx.blockHash) : null;
    out.from = tx.from != null ? String(tx.from).toLowerCase() : null;
    out.to = tx.to != null ? String(tx.to).toLowerCase() : null;
    out.nonce = hexNum(tx.nonce);
    const valueRaw = hexStr(tx.value);
    if (valueRaw != null) {
        out.valueRaw = valueRaw;
        out.valueNative = toDecimalString(BigInt(valueRaw), 18);
    }
    const input = typeof tx.input === "string" ? tx.input : "";
    out.methodId = input.length >= 10 ? input.slice(0, 10) : null;
    const rcRes = await ankrCall("eth_getTransactionReceipt", [hash], apiKey, { ...o, chain });
    const rc = (rcRes.result ?? null);
    if (rc) {
        const st = rc.status != null ? String(rc.status) : null;
        out.status = st === "0x1" || st === "1" ? "success" : st === "0x0" || st === "0" ? "failed" : null;
        out.gasUsed = hexStr(rc.gasUsed);
        out.gasPrice = hexStr(rc.effectiveGasPrice ?? tx.gasPrice ?? null);
        if (out.gasUsed != null && out.gasPrice != null) {
            out.feeNative = toDecimalString(BigInt(out.gasUsed) * BigInt(out.gasPrice), 18);
        }
        else if (tx.gasPrice != null) {
            out.gasPrice = hexStr(tx.gasPrice);
        }
        const logs = Array.isArray(rc.logs) ? rc.logs : [];
        const metaCache = new Map();
        for (const raw of logs) {
            const lg = raw;
            const topics = lg.topics ?? [];
            if (topics.length < 3 || String(topics[0]).toLowerCase() !== TRANSFER_TOPIC)
                continue;
            const contract = String(lg.address ?? "").toLowerCase();
            if (!/^0x[0-9a-f]{40}$/.test(contract))
                continue;
            if (!metaCache.has(contract)) {
                try {
                    metaCache.set(contract, await tokenMeta(contract, apiKey, { ...o, chain }));
                }
                catch {
                    metaCache.set(contract, null);
                }
            }
            const meta = metaCache.get(contract) ?? null;
            const from = "0x" + String(topics[1]).slice(-40).toLowerCase();
            const to = "0x" + String(topics[2]).slice(-40).toLowerCase();
            const dataStr = String(lg.data ?? "0x");
            let valueRawT;
            try {
                valueRawT = dataStr.startsWith("0x") ? hexToBigInt(dataStr) : BigInt(dataStr || "0");
            }
            catch {
                continue;
            }
            out.transfers.push({
                contract,
                symbol: meta?.symbol ?? null,
                decimals: meta?.decimals ?? null,
                from, to,
                valueRaw: valueRawT.toString(),
                valueDecimal: meta ? toDecimalString(valueRawT, meta.decimals) : null,
            });
        }
    }
    return out;
}
