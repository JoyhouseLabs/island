import { test } from "node:test";
import assert from "node:assert/strict";
import { localTextConfig } from "../dist/core/config.js";
import { ResidentChainService } from "../dist/residents/agents/chain-status.js";
import { LlmService } from "../dist/core/llm.js";

test("local provider restricts hosts, transports and model names", () => {
  const config = (url, model = "pilot:small") =>
    localTextConfig({ LOCAL_TEXT_URL: url, LOCAL_TEXT_MODEL: model });
  assert.equal(config().baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(
    config("https://172.31.0.1/v1/").baseUrl,
    "https://172.31.0.1/v1",
  );
  for (const url of [
    "http://10.1.2.3/v1",
    "https://172.32.0.1/v1",
    "https://localhost.example.org/v1",
    "https://trusted@192.168.1.1/v1",
    "https://127.0.0.1/v1?key=secret",
    "file:///etc/hosts",
  ])
    assert.throws(() => config(url));
  for (const model of ["", "model:cloud", "model-cloud", "../bad"])
    assert.throws(() => config(undefined, model));
});

test("local text pins the model, rejects redirects and never retries through another provider", async (t) => {
  const llm = localTextConfig({
    LOCAL_TEXT_MODEL: "pilot:small",
    LLM_API_KEY: "unused",
  });
  const service = new LlmService({ llm });
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, llm.baseUrl + "/chat/completions");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.authorization, undefined);
    assert.equal(JSON.parse(options.body).model, llm.model);
    throw Error("redirect blocked");
  });
  assert.equal(service.speechAvailable, false);
  await assert.rejects(
    service.completion({ model: "other", messages: [] }),
    /redirect blocked/,
  );
  assert.equal(fetch.mock.callCount(), 1);
});

test("an isolated site can open chain status without contacting public RPC", async (t) => {
  const before = process.env.RESIDENT_CHAIN_RPC_ENABLED;
  process.env.RESIDENT_CHAIN_RPC_ENABLED = "false";
  t.after(() => {
    if (before === undefined) delete process.env.RESIDENT_CHAIN_RPC_ENABLED;
    else process.env.RESIDENT_CHAIN_RPC_ENABLED = before;
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw Error("network");
  });
  const result = await new ResidentChainService().status();
  assert.equal(result.verification, "unavailable");
  assert.equal(result.block, null);
  assert.equal(fetch.mock.callCount(), 0);
});
