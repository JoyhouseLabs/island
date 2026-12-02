import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { residentChain } from "@island/contracts";
import {
  readResidentChain,
  ResidentChainService,
} from "../dist/residents/agents/chain-status.js";

const runtimes = JSON.parse(
  readFileSync(
    new URL("./fixtures/resident-chain-runtime.json", import.meta.url),
  ),
);
const word = (v) => "0x" + BigInt(v).toString(16).padStart(64, "0");
const admin = "0x8ac5fa920d2539a41c35660787e1258132d65949";
function rpcFixture() {
  const calls = [];
  const rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === "eth_chainId") return "0x38";
    if (method === "eth_blockNumber")
      return "0x" + (residentChain.deploymentBlock + 100).toString(16);
    if (method === "eth_getCode") return runtimes[params[0].toLowerCase()];
    if (method === "eth_call")
      return {
        "0x11464fbe": word(residentChain.implementation),
        "0xcb8b99c5": word(56),
        "0x8da5cb5b": word(admin),
      }[params[0].data];
    throw Error("unexpected RPC method: " + method);
  };
  return { rpc, calls };
}
test("mainnet status checks all runtimes and getters at one confirmed block", async () => {
  const { rpc, calls } = rpcFixture();
  const result = await readResidentChain(rpc);
  assert.equal(result.verification, "verified");
  assert.equal(result.block, String(residentChain.deploymentBlock + 85));
  assert.equal(result.administrator, admin);
  assert.equal(result.integration, "contracts_only");
  assert.equal(calls.length, 8);
  for (const c of calls.slice(2))
    assert.equal(c.params[1], "0x" + BigInt(result.block).toString(16));
});
test("wrong network, empty/changed runtime and wrong immutable getters never verify", async () => {
  for (const [method, replacement] of [
    ["eth_chainId", "0x61"],
    ["eth_getCode", "0x"],
    ["eth_getCode", "0xff"],
    ["eth_call", word(97)],
    ["eth_blockNumber", "0x10"],
  ]) {
    const { rpc } = rpcFixture();
    const value = await readResidentChain((m, p) =>
      m === method ? Promise.resolve(replacement) : rpc(m, p),
    );
    assert.equal(value.verification, "mismatch", method);
    assert.equal(value.administrator, null);
    assert.equal(value.block, null);
  }
});
test("RPC failure and malformed quantities are unavailable, not a verified or empty chain", async () => {
  for (const rpc of [
    async () => {
      throw Error("provider failure");
    },
    async () => null,
  ]) {
    const value = await readResidentChain(rpc);
    assert.equal(value.verification, "unavailable");
    assert.equal(value.block, null);
  }
});
test("legitimate administrator changes do not invalidate immutable deployment identity", async () => {
  const { rpc } = rpcFixture();
  const next = "0x1234567890123456789012345678901234567890";
  const value = await readResidentChain((m, p) =>
    m === "eth_call" && p[0].data === "0x8da5cb5b"
      ? Promise.resolve(word(next))
      : rpc(m, p),
  );
  assert.equal(value.verification, "verified");
  assert.equal(value.administrator, next);
});
test("concurrent public status reads coalesce and use cached result", async () => {
  const original = globalThis.fetch;
  const { rpc, calls } = rpcFixture();
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "https://bsc-dataseed.bnbchain.org");
    const body = JSON.parse(options.body);
    return new Response(
      JSON.stringify({ id: 1, result: await rpc(body.method, body.params) }),
    );
  };
  try {
    const service = new ResidentChainService();
    const values = await Promise.all(
      Array.from({ length: 20 }, () => service.status()),
    );
    assert.ok(values.every((v) => v.verification === "verified"));
    assert.equal(calls.length, 8);
    assert.deepEqual(await service.status(), values[0]);
    assert.equal(calls.length, 8);
  } finally {
    globalThis.fetch = original;
  }
});
