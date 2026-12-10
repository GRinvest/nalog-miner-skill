import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  ankrCall, assertAddress, extractAnkrKey, hexToBigInt, toDecimalString, normalizeTransfer,
  tokenMeta, getBalance, getTransfers, getTransaction, assertTxHash, USDT_BSC, TRANSFER_TOPIC,
} from "../../dist/integrations/ankr/ankr.js";
import { resolveAnkrKey, saveAnkrKey, keysFilePath } from "../../dist/src/config.js";
import { EXIT } from "../../dist/src/errors.js";

const dir = mkdtempSync(join(tmpdir(), "nalog-ankr-"));
process.env.NALOG_CONFIG_DIR = dir;
delete process.env.ANKR_API_KEY;

const KEY = "test-ankr-key";
const ADDR = "0x8894E0a0c962CB723c1976a4421c95949bE2D4E3";
const FROM = "0xE0554a476A092703abdB3Ef35c80e0D76d32939F";
const pad = (a) => "0x" + "0".repeat(24) + a.slice(2).toLowerCase();
const symHex = "0x" + "0000000000000000000000000000000000000000000000000000000000000020" +
  "0000000000000000000000000000000000000000000000000000000000000004" +
  Buffer.from("USDT").toString("hex").padEnd(64, "0");

function rpcReply(result, headers = {}, status = 200) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, result });
  return { ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => body };
}
function rpcError(code, message) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code, message } });
  return { ok: true, status: 200, headers: { get: () => null }, text: async () => body };
}
function callHandler(params) {
  const data = params[0].data;
  if (data === "0x313ce567") return "0x12";
  if (data === "0x95d89b41") return symHex;
  if (data.startsWith("0x70a08231")) return "0x" + BigInt("1234500000000000000000").toString(16);
  throw new Error("unexpected eth_call " + data);
}
function mockRpc(handlers, headers = {}) {
  return async (url, init) => {
    const req = JSON.parse(init.body);
    const h = handlers[req.method];
    if (h === undefined) throw new Error("unexpected method " + req.method);
    return rpcReply(typeof h === "function" ? h(req.params, url, init) : h, headers);
  };
}

test("method allowlist: eth_sendRawTransaction is refused before the network", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return rpcReply("0x"); };
  await assert.rejects(() => ankrCall("eth_sendRawTransaction", ["0xdead"], KEY, { fetchImpl }), (e) => e.exit === EXIT.usage);
  await assert.rejects(() => ankrCall("personal_sendTransaction", [], KEY, { fetchImpl }), (e) => e.exit === EXIT.usage);
  assert.equal(called, false);
});

test("URL contains chain/key; tier>0 sends Accept-Token-Tier and reads Token-Tier", async () => {
  let url, init;
  const fetchImpl = async (u, i) => { url = u; init = i; return rpcReply("0x38", { "token-tier": "1" }); };
  const r = await ankrCall("eth_chainId", [], KEY, { fetchImpl, chain: "bsc", tier: 2 });
  assert.ok(url.endsWith("/bsc/" + KEY));
  assert.equal(init.headers["Accept-Token-Tier"], "2");
  assert.equal(r.tokenTier, "1");
  assert.equal(r.result, "0x38");
});

test("tier 0 (default) does not send Accept-Token-Tier", async () => {
  let init;
  await ankrCall("eth_blockNumber", [], KEY, { fetchImpl: async (_u, i) => { init = i; return rpcReply("0x1"); } });
  assert.equal(init.headers["Accept-Token-Tier"], undefined);
});

test("missing key is exit 3", async () => {
  await assert.rejects(() => ankrCall("eth_chainId", [], "", {}), (e) => e.exit === EXIT.auth);
});

test("-32000 Unauthorized is exit 3; -32602 is exit 2; -32601 is exit 6", async () => {
  await assert.rejects(() => ankrCall("eth_chainId", [], KEY, { fetchImpl: async () => rpcError(-32000, "Unauthorized: You must authenticate your request with an API key.") }), (e) => e.exit === EXIT.auth);
  await assert.rejects(() => ankrCall("eth_getLogs", [], KEY, { fetchImpl: async () => rpcError(-32602, "invalid params") }), (e) => e.exit === EXIT.data);
  await assert.rejects(() => ankrCall("eth_chainId", [], KEY, { fetchImpl: async () => rpcError(-32601, "method not found") }), (e) => e.exit === EXIT.usage);
});

test("hexToBigInt + toDecimalString: 18 decimals, trailing zeros are trimmed", () => {
  assert.equal(hexToBigInt("0x12"), 18n);
  assert.equal(hexToBigInt("0x"), 0n);
  assert.equal(toDecimalString(BigInt("1234500000000000000000"), 18), "1234.5");
  assert.equal(toDecimalString(BigInt("5000000000000000000"), 18), "5");
  assert.equal(toDecimalString(0n, 18), "0");
  assert.equal(toDecimalString(BigInt("1000000"), 6), "1");
});

test("assertAddress: invalid address is exit 6", () => {
  assert.throws(() => assertAddress("0x123"), (e) => e.exit === EXIT.usage);
  assert.throws(() => assertAddress("not-an-address"), (e) => e.exit === EXIT.usage);
  assert.equal(assertAddress(ADDR), ADDR);
});

test("normalizeTransfer: raw topics/data become from/to/value/txHash/blockNumber", () => {
  const log = {
    address: USDT_BSC, topics: [TRANSFER_TOPIC, pad(FROM), pad(ADDR)],
    data: "0x" + BigInt("5000000000000000000").toString(16).padStart(64, "0"),
    transactionHash: "0xabc123", blockNumber: "0x1234", logIndex: "0x0",
  };
  const row = normalizeTransfer(log, 18);
  assert.equal(row.from, FROM.toLowerCase());
  assert.equal(row.to, ADDR.toLowerCase());
  assert.equal(row.value, "5000000000000000000");
  assert.equal(row.valueDecimal, "5");
  assert.equal(row.txHash, "0xabc123");
  assert.equal(row.blockNumber, 4660);
  assert.equal(row.contract, USDT_BSC.toLowerCase());
});

test("normalizeTransfer: decoded TORPC args and renamed fields", () => {
  const log = { event: "Transfer", contract: USDT_BSC, args: { from: FROM, to: ADDR, value: "5000000000000000000" }, tx_hash: "0xabc123", block_number: 4660 };
  const row = normalizeTransfer(log, 18);
  assert.equal(row.valueDecimal, "5");
  assert.equal(row.txHash, "0xabc123");
  assert.equal(row.blockNumber, 4660);
  assert.equal(row.to, ADDR.toLowerCase());
});

test("tokenMeta: decimals 18, symbol USDT (dynamic string)", async () => {
  const meta = await tokenMeta(USDT_BSC, KEY, { fetchImpl: mockRpc({ eth_call: callHandler }) });
  assert.equal(meta.decimals, 18);
  assert.equal(meta.symbol, "USDT");
});

test("getBalance (token): balanceOf becomes a decimal string", async () => {
  const r = await getBalance(ADDR, KEY, { fetchImpl: mockRpc({ eth_call: callHandler }) });
  assert.equal(r.token.balance, "1234.5");
  assert.equal(r.token.symbol, "USDT");
  assert.equal(r.token.decimals, 18);
  assert.equal(r.chain, "bsc");
});

test("getBalance --native: eth_getBalance → BNB 18 decimals", async () => {
  const r = await getBalance(ADDR, KEY, { native: true, fetchImpl: mockRpc({ eth_getBalance: "0x" + BigInt("2000000000000000000").toString(16) }) });
  assert.equal(r.native.balance, "2");
  assert.equal(r.native.symbol, "BNB");
});

test("getTransfers direction in: topics[2] is the padded address; rows are normalized", async () => {
  const captured = [];
  const rawLog = { address: USDT_BSC, topics: [TRANSFER_TOPIC, pad(FROM), pad(ADDR)], data: "0x" + BigInt("5000000000000000000").toString(16).padStart(64, "0"), transactionHash: "0xabc", blockNumber: "0x186a0", logIndex: "0x0" };
  const handlers = {
    eth_blockNumber: "0x186a0",
    eth_call: callHandler,
    eth_getLogs: (params) => { captured.push(params); return [rawLog]; },
  };
  const r = await getTransfers(ADDR, KEY, { fromBlock: 99000, toBlock: 100000, direction: "in", fetchImpl: mockRpc(handlers) });
  assert.equal(captured[0][0].topics[2], pad(ADDR));
  assert.equal(captured[0][0].topics[1], null);
  assert.equal(r.count, 1);
  assert.equal(r.rows[0].valueDecimal, "5");
  assert.equal(r.rows[0].txHash, "0xabc");
  assert.equal(r.direction, "in");
});

test("getTransfers direction out: topics[1] = padded address", async () => {
  const captured = [];
  const handlers = { eth_blockNumber: "0x186a0", eth_call: callHandler, eth_getLogs: (p) => { captured.push(p); return []; } };
  await getTransfers(ADDR, KEY, { fromBlock: 99000, toBlock: 100000, direction: "out", fetchImpl: mockRpc(handlers) });
  assert.equal(captured[0][0].topics[1], pad(ADDR));
  assert.equal(captured[0][0].topics[2], null);
});

test("getTransfers: a 12000-block range becomes 3 chunks of 5000", async () => {
  let calls = 0;
  const handlers = { eth_blockNumber: "0x20000", eth_call: callHandler, eth_getLogs: () => { calls++; return []; } };
  const r = await getTransfers(ADDR, KEY, { fromBlock: 0, toBlock: 11999, fetchImpl: mockRpc(handlers) });
  assert.equal(calls, 3);
  assert.equal(r.chunks, 3);
  assert.equal(r.truncated, false);
});

test("getTransfers: maxChunks caps chunks and sets truncated", async () => {
  let calls = 0;
  const handlers = { eth_blockNumber: "0x20000", eth_call: callHandler, eth_getLogs: () => { calls++; return []; } };
  const r = await getTransfers(ADDR, KEY, { fromBlock: 0, toBlock: 100000, maxChunks: 2, fetchImpl: mockRpc(handlers) });
  assert.equal(calls, 2);
  assert.equal(r.truncated, true);
});

test("saveAnkrKey writes the ankr section in keys.json (600), resolveAnkrKey reads it", () => {
  const path = saveAnkrKey("ANKRFILEKEY");
  assert.equal(path, keysFilePath());
  assert.equal((statSync(path).mode & 0o777).toString(8), "600");
  const info = resolveAnkrKey();
  assert.equal(info.source, "file");
  assert.equal(info.key, "ANKRFILEKEY");
});

test("resolveAnkrKey: env wins over the file (child process)", () => {
  const cfgPath = fileURLToPath(new URL("../../dist/src/config.js", import.meta.url));
  const childDir = mkdtempSync(join(tmpdir(), "nalog-ankr-env-"));
  const script = `import { saveAnkrKey, resolveAnkrKey } from ${JSON.stringify(cfgPath)}; saveAnkrKey("FILEK"); console.log(JSON.stringify(resolveAnkrKey()));`;
  const envSent = { ...process.env, NALOG_CONFIG_DIR: childDir, ANKR_API_KEY: "ENVK" };
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: envSent });
  assert.equal(r.status, 0, r.stderr);
  const info = JSON.parse(r.stdout);
  assert.equal(info.source, "env");
  assert.equal(info.key, "ENVK");
});

// --- CLI (spawn, no network) ---
const CLI = fileURLToPath(new URL("../../dist/src/cli.js", import.meta.url));
const cliDir = mkdtempSync(join(tmpdir(), "nalog-ankr-cli-"));
function run(args, { input = "", env = {} } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    input, encoding: "utf8",
    env: { ...process.env, NALOG_CONFIG_DIR: cliDir, ANKR_API_KEY: "", ...env },
  });
}

test("ankr key set via stdin writes mode 600 and does not print the key", () => {
  // Build the fake key from parts: the transport truncates secret-like literals in files.
  const fakeKey = ["ankr", "unit", "test", "000123"].join("-");
  const r = run(["ankr", "key", "set"], { input: JSON.stringify({ apiKey: fakeKey }) });
  assert.equal(r.status, 0);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.equal(body.mode, "600");
  assert.ok(!r.stdout.includes(fakeKey));
});

test("extractAnkrKey: endpoint URL (multichain/bsc) yields the key; bare key; garbage is exit 6", () => {
  assert.equal(extractAnkrKey("https://rpc.ankr.com/multichain/abcdef1234567890abcdef"), "abcdef1234567890abcdef");
  assert.equal(extractAnkrKey("https://rpc.ankr.com/bsc/abcdef1234567890abcdef"), "abcdef1234567890abcdef");
  assert.equal(extractAnkrKey("abcdef1234567890abcdef"), "abcdef1234567890abcdef");
  assert.throws(() => extractAnkrKey("https://rpc.ankr.com/multichain/"), (e) => e.exit === EXIT.usage);
  assert.throws(() => extractAnkrKey("short"), (e) => e.exit === EXIT.usage);
});

test("ankr key set accepts an endpoint URL (JSON and bare)", () => {
  const r = run(["ankr", "key", "set"], { input: '{"endpoint":"https://rpc.ankr.com/multichain/abcdef1234567890abcdef"}' });
  assert.equal(r.status, 0);
  const data = JSON.parse(readFileSync(join(cliDir, "keys.json"), "utf8"));
  assert.equal(data.ankr.apiKey, "abcdef1234567890abcdef");
  const r2 = run(["ankr", "key", "set"], { input: "https://rpc.ankr.com/bsc/abcdef1234567890abcdef" });
  assert.equal(r2.status, 0);
});

test("ankr without a key is exit 3", () => {
  const empty = mkdtempSync(join(tmpdir(), "nalog-ankr-empty-"));
  const r = run(["ankr", "doctor"], { env: { NALOG_CONFIG_DIR: empty } });
  assert.equal(r.status, 3);
});

test("ankr balance without --address is exit 6 before the network", () => {
  const r = run(["ankr", "balance"], { env: { ANKR_API_KEY: "***" } });
  assert.equal(r.status, 6);
  assert.match(JSON.parse(r.stderr).error.message, /--address/);
});

test("ankr unknown subcommand is exit 6", () => {
  const r = run(["ankr", "send"], { env: { ANKR_API_KEY: "***" } });
  assert.equal(r.status, 6);
});

const TXHASH = "0x" + "ab".repeat(32);

test("assertTxHash: 0x + 64 hex, lowercased; anything else is exit 6", () => {
  assert.equal(assertTxHash("0x" + "AB".repeat(32)), "0x" + "ab".repeat(32));
  assert.throws(() => assertTxHash("0x1234"), (e) => e.exit === EXIT.usage);
  assert.throws(() => assertTxHash("not-a-hash"), (e) => e.exit === EXIT.usage);
});

test("getTransaction: tx + receipt become value/status/fee and a decoded USDT transfer", async () => {
  const fetchImpl = mockRpc({
    eth_getTransactionByHash: {
      hash: TXHASH, blockNumber: "0x10", blockHash: "0xbeef",
      from: ADDR, to: USDT_BSC, value: "0x0", nonce: "0x7",
      gasPrice: "0x3b9aca00", input: "0xa9059cbb" + "0".repeat(120),
    },
    eth_getTransactionReceipt: {
      status: "0x1", gasUsed: "0x5208", effectiveGasPrice: "0x3b9aca00",
      logs: [{
        address: USDT_BSC,
        topics: [TRANSFER_TOPIC, pad(ADDR), pad(FROM)],
        data: "0x" + BigInt("51000000000000000000").toString(16).padStart(64, "0"),
      }],
    },
    eth_call: callHandler,
  });
  const r = await getTransaction(TXHASH, KEY, { fetchImpl });
  assert.equal(r.found, true);
  assert.equal(r.blockNumber, 16);
  assert.equal(r.status, "success");
  assert.equal(r.methodId, "0xa9059cbb");
  assert.equal(r.gasUsed, "21000");
  assert.equal(r.feeNative, "0.000021");
  assert.equal(r.transfers.length, 1);
  assert.equal(r.transfers[0].symbol, "USDT");
  assert.equal(r.transfers[0].valueDecimal, "51");
  assert.equal(r.transfers[0].to, FROM.toLowerCase());
});

test("getTransaction: unknown hash is found:false, not an error", async () => {
  const fetchImpl = mockRpc({ eth_getTransactionByHash: null }, {});
  const r = await getTransaction(TXHASH, KEY, { fetchImpl });
  assert.equal(r.found, false);
  assert.equal(r.transfers.length, 0);
});

test("getTransaction: failed receipt reports status failed", async () => {
  const fetchImpl = mockRpc({
    eth_getTransactionByHash: { hash: TXHASH, blockNumber: "0x10", from: ADDR, to: FROM, value: "0xde0b6b3a7640000", gasPrice: "0x3b9aca00" },
    eth_getTransactionReceipt: { status: "0x0", gasUsed: "0x5208", effectiveGasPrice: "0x3b9aca00", logs: [] },
  });
  const r = await getTransaction(TXHASH, KEY, { fetchImpl });
  assert.equal(r.status, "failed");
  assert.equal(r.valueNative, "1");
});
