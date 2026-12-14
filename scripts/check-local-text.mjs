// Synthetic inputs only. No site login, database or model download.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { localTextConfig } from "../apps/api/dist/core/config.js";
import { LlmService } from "../apps/api/dist/core/llm.js";

const llm = localTextConfig(process.env);
const service = new LlmService({ llm });
const headers = llm.apiKey ? { authorization: "Bearer " + llm.apiKey } : {};
const options = {
  headers,
  redirect: "error",
  signal: AbortSignal.timeout(5000),
};
const models = await fetch(llm.baseUrl + "/models", options);
assert.equal(models.ok, true, "Local endpoint must support /models");
assert.ok(
  (await models.json()).data.some((m) => m.id === llm.model),
  "Install the configured model first",
);
if (process.env.LOCAL_TEXT_DIGEST) {
  const response = await fetch(new URL("/api/tags", llm.baseUrl), options);
  const model = (await response.json()).models.find(
    (m) => m.name === llm.model,
  );
  assert.equal(
    model?.digest,
    process.env.LOCAL_TEXT_DIGEST,
    "local model digest mismatch",
  );
}
assert.equal(service.speechAvailable, false);
const begin = performance.now();
const prompt = (content) => ({
  model: "ignored-persona-model",
  messages: [{ role: "user", content }],
  maxTokens: 64,
  temperature: 0,
});
const texts = await Promise.all(
  [
    "一句话总结：小树发芽了。小树长出了绿叶。",
    "用一句中文回答：怎样观察一片树叶？",
  ].map((x) => service.completion(prompt(x))),
);
assert.ok(texts.every((x) => x.trim().length > 0));
console.log(
  "PASS",
  llm.model,
  "2 concurrent completions, lengths",
  texts.map((t) => t.length),
  "ms",
  Math.round(performance.now() - begin),
);
let settle;
const settled = new Promise((r) => {
  settle = r;
});
let abortedFinished = false;
const server = createServer(async (req, res) => {
  const cancel = req.url === "/cancel";
  try {
    await service.streamChat(
      { raw: req },
      { raw: res, hijack() {} },
      {
        ...prompt(
          cancel
            ? "从一数到一百，每个数字占一行。"
            : "用一句话告诉我为什么树下有影子。",
        ),
        onFinish() {
          if (cancel) abortedFinished = true;
        },
      },
    );
  } catch {
    res.writeHead(502);
    res.end();
  } finally {
    if (cancel) settle();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = "http://127.0.0.1:" + server.address().port;
try {
  const answer = await (await fetch(url)).text();
  assert.match(answer, /event: delta/);
  assert.match(answer, /event: done/);
  const controller = new AbortController();
  const stream = await fetch(url + "/cancel", { signal: controller.signal });
  assert.equal((await stream.body.getReader().read()).done, false);
  controller.abort();
  await Promise.race([
    settled,
    new Promise((_, reject) =>
      setTimeout(() => reject(Error("cancellation stalled")), 5000).unref(),
    ),
  ]);
  assert.equal(abortedFinished, false);
  console.log(
    "PASS streamed deltas and cancellation without a saved completion",
  );
} finally {
  server.closeAllConnections();
  server.close();
}
const offline = new LlmService({ llm: { ...llm, baseUrl: url + "/v1" } });
await assert.rejects(() => offline.completion(prompt("合成测试")));
assert.equal(new LlmService({ llm: null }).available, false);
console.log("PASS closed local endpoint, text disabled");
