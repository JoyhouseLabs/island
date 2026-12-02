import { test } from "node:test";
import assert from "node:assert/strict";
import {
  publicIPv4,
  endpointURL,
  rpcResult,
  McpConnection,
} from "../dist/residents/agents/mcp.js";
import { parseDecision } from "../dist/residents/agents/runtime.js";
import { validateToolInput } from "../dist/residents/agents/tool-schema.js";
import {
  agentConfigSchema,
  mcpSkillSchema,
} from "../../../open/packages/contracts/dist/index.js";

test("MCP rejects local/private/reserved addresses and credential-bearing endpoints", () => {
  for (const ip of [
    "0.0.0.0",
    "10.0.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.0.1",
    "100.64.0.1",
    "198.18.0.1",
    "203.0.113.1",
    "224.0.0.1",
    "::1",
    "::ffff:127.0.0.1",
  ])
    assert.equal(publicIPv4(ip), false, ip);
  assert.equal(publicIPv4("8.8.8.8"), true);
  for (const url of [
    "http://example.com/mcp",
    "https://127.0.0.1/mcp",
    "https://localhost/mcp",
    "https://example.com:8443/mcp",
    "https://u:p@example.com/mcp",
    "https://example.com/mcp?token=secret",
  ])
    assert.throws(() => endpointURL(url));
  assert.equal(endpointURL("https://example.com/mcp").hostname, "example.com");
});
test("JSON and chunked SSE require the matching JSON-RPC response, not a server request", () => {
  assert.equal(
    rpcResult(
      '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}',
      "application/json",
      1,
    ).result.ok,
    true,
  );
  assert.equal(
    rpcResult(
      'data: {"jsonrpc":"2.0","id":2,"method":"sampling/createMessage"}\n\n',
      "text/event-stream",
      1,
    ),
    null,
  );
  const stream =
    'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\r\n\r\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\r\n\r\n';
  assert.equal(rpcResult(stream.slice(0, -2), "text/event-stream", 1), null);
  assert.equal(rpcResult(stream, "text/event-stream", 1).result.ok, true);
});
test("MCP handshake, paginated tools and text result redaction", async () => {
  process.env.ISLAND_MCP_UNIT_TOKEN = "unit-secret-value";
  const connection = new McpConnection({
    endpoint: "https://example.com/mcp",
    tokenEnv: "ISLAND_MCP_UNIT_TOKEN",
  });
  const calls = [];
  connection.post = async (method, params) => {
    calls.push(method);
    if (method === "initialize")
      return { protocolVersion: "2025-11-25", capabilities: { tools: {} } };
    if (method === "notifications/initialized") return {};
    if (method === "tools/list")
      return {
        tools: [
          {
            name: params.cursor ? "second" : "first",
            inputSchema: { type: "object" },
          },
        ],
        ...(params.cursor ? {} : { nextCursor: "next" }),
      };
    return {
      content: [
        { type: "text", text: "unit-secret-value hello" },
        { type: "resource_link", uri: "https://secret.test" },
      ],
    };
  };
  await connection.connect();
  assert.equal((await connection.tools()).length, 2);
  assert.equal(await connection.call("first", {}), "[凭据已隐藏] hello");
  assert.deepEqual(calls, [
    "initialize",
    "notifications/initialized",
    "tools/list",
    "tools/list",
    "tools/call",
  ]);
  delete process.env.ISLAND_MCP_UNIT_TOKEN;
});
test("MCP protocol mismatch, tool errors and missing credentials fail closed", async () => {
  assert.throws(
    () =>
      new McpConnection({
        endpoint: "https://example.com/mcp",
        tokenEnv: "ISLAND_MCP_MISSING",
      }),
  );
  const c = new McpConnection({
    endpoint: "https://example.com/mcp",
    tokenEnv: "",
  });
  c.post = async () => ({
    protocolVersion: "unrecognized",
    capabilities: { tools: {} },
  });
  await assert.rejects(() => c.connect());
  c.post = async () => ({
    isError: true,
    content: [{ type: "text", text: "private upstream error" }],
  });
  await assert.rejects(
    () => c.call("a", {}),
    (e) => !e.message.includes("private"),
  );
});
test("decisions cannot invent skills or smuggle invalid builtin arguments", () => {
  assert.equal(
    parseDecision('{"intent":"歇一会","skill":null,"arguments":{}}', []).skill,
    null,
  );
  assert.throws(() =>
    parseDecision('{"intent":"x","skill":"danger.tool","arguments":{}}', [
      "island.observe",
    ]),
  );
  assert.throws(() =>
    parseDecision(
      '{"intent":"x","skill":"island.remember","arguments":{"content":""}}',
      ["island.remember"],
    ),
  );
  assert.throws(() =>
    parseDecision(
      '{"intent":"x","skill":"island.rest","arguments":{"command":"exec"}}',
      ["island.rest"],
    ),
  );
});
test("tool input schema validates required fields, types and additional fields without network refs", () => {
  const schema = {
    type: "object",
    properties: { city: { type: "string", maxLength: 20 } },
    required: ["city"],
    additionalProperties: false,
  };
  validateToolInput(schema, { city: "杭州" });
  for (const args of [{}, { city: 123 }, { city: "杭州", admin: true }])
    assert.throws(() => validateToolInput(schema, args));
  assert.throws(() =>
    validateToolInput(
      {
        type: "object",
        properties: { x: { $ref: "https://example.com/schema" } },
      },
      { x: 1 },
    ),
  );
});
test("configuration is bounded and autonomous external calls default off", () => {
  const cfg = agentConfigSchema.parse({});
  assert.equal(cfg.autonomy.enabled, false);
  assert.equal(cfg.memory.longTerm, true);
  assert.throws(() =>
    agentConfigSchema.parse({ autonomy: { intervalSeconds: 1 } }),
  );
  assert.throws(() =>
    agentConfigSchema.parse({ skills: Array(13).fill("island.observe") }),
  );
  const skill = mcpSkillSchema.parse({
    id: "weather",
    label: "天气",
    endpoint: "https://example.com/mcp",
    tool: "weather",
  });
  assert.equal(skill.enabled, false);
  assert.equal(skill.autonomousAllowed, false);
  assert.throws(() =>
    mcpSkillSchema.parse({ ...skill, tokenEnv: "LLM_API_KEY" }),
  );
});

test("HTTP transport pins checked DNS, carries sessions and rechecks permission just before tools/call", async () => {
  const { default: https } = await import("node:https");
  const { default: dns } = await import("node:dns/promises");
  const { EventEmitter } = await import("node:events");
  const { syncBuiltinESMExports } = await import("node:module");
  const { mock } = await import("node:test");
  const requests = [];
  let allowed = true;
  mock.method(dns, "lookup", async () => [{ address: "8.8.8.8", family: 4 }]);
  mock.method(https, "request", (url, options, onResponse) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = (body) =>
      queueMicrotask(() => {
        const message = body ? JSON.parse(body) : { method: "close" };
        requests.push({ url, options, message });
        const res = new EventEmitter();
        res.statusCode = 200;
        res.headers = {
          "content-type": "application/json",
          "mcp-session-id": "unit-session",
        };
        res.resume = () => {};
        res.setEncoding = () => {};
        onResponse(res);
        const result =
          message.method === "initialize"
            ? { protocolVersion: "2025-11-25", capabilities: { tools: {} } }
            : message.method === "tools/call"
              ? { content: [{ type: "text", text: "ok" }] }
              : {};
        res.emit(
          "data",
          JSON.stringify({ jsonrpc: "2.0", id: message.id, result }),
        );
        res.emit("end");
      });
    return req;
  });
  syncBuiltinESMExports();
  try {
    const c = new McpConnection(
      { endpoint: "https://example.com/mcp", tokenEnv: "" },
      async () => {
        if (!allowed) throw Error("revoked");
      },
    );
    await c.connect();
    await c.call("weather", {});
    assert.equal(requests.length, 3);
    assert.equal(requests[2].options.headers["Mcp-Session-Id"], "unit-session");
    requests[2].options.lookup("example.com", {}, (_err, address, family) => {
      assert.equal(address, "8.8.8.8");
      assert.equal(family, 4);
    });
    allowed = false;
    await assert.rejects(() => c.call("weather", {}));
    assert.equal(requests.length, 3);
    await c.close();
    assert.equal(requests.at(-1).options.method, "DELETE");
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});
test("HTTP transport refuses DNS rebinding to local addresses before opening a socket", async () => {
  const { default: https } = await import("node:https");
  const { default: dns } = await import("node:dns/promises");
  const { syncBuiltinESMExports } = await import("node:module");
  const { mock } = await import("node:test");
  mock.method(dns, "lookup", async () => [{ address: "127.0.0.1", family: 4 }]);
  let sockets = 0;
  mock.method(https, "request", () => {
    sockets++;
    throw Error("must not connect");
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(() =>
      new McpConnection({
        endpoint: "https://example.com/mcp",
        tokenEnv: "",
      }).connect(),
    );
    assert.equal(sockets, 0);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});
