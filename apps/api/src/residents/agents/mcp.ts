import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import type { McpSkill } from "@island/contracts";
import { ApiError } from "../../core/errors.js";

const failure = () =>
  new ApiError(
    502,
    "MCP_UNAVAILABLE",
    "这项技能暂时不可用，请管理员检查服务配置。",
  );
export function publicIPv4(ip: string): boolean {
  if (isIP(ip) !== 4) return false;
  const [a = 0, b = 0, c = 0] = ip.split(".").map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}
export function endpointURL(endpoint: string): URL {
  const url = new URL(endpoint);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.port && url.port !== "443") ||
    isIP(url.hostname) ||
    url.hostname === "localhost" ||
    !url.hostname.includes(".")
  )
    throw new ApiError(
      400,
      "MCP_ENDPOINT",
      "MCP 使用公开 HTTPS 域名地址；凭据请使用专用环境变量。",
    );
  return url;
}
export type McpTool = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
  execution?: { taskSupport?: string };
};
type Rpc = {
  jsonrpc?: string;
  id?: number;
  result?: any;
  error?: unknown;
  method?: string;
};
/** Parse only the response to this request; server requests never become executable instructions. */
export function rpcResult(text: string, type: string, id: number): Rpc | null {
  const entries = type.includes("text/event-stream")
    ? text
        .replace(/\r\n/g, "\n")
        .split("\n\n")
        .slice(0, -1)
        .flatMap((event) => {
          const data = event
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trimStart())
            .join("\n");
          if (!data) return [];
          try {
            return [JSON.parse(data)];
          } catch {
            return [];
          }
        })
    : (() => {
        try {
          return [JSON.parse(text)];
        } catch {
          return [];
        }
      })();
  return (
    entries.find(
      (v: Rpc) =>
        v &&
        v.jsonrpc === "2.0" &&
        v.id === id &&
        ("result" in v || "error" in v),
    ) ?? null
  );
}
/** Deliberately bounded MCP 2025-11-25 Streamable HTTP client. No stdio, redirects,
 * OAuth discovery, sampling, elicitation, background tasks or remote resource fetching. */
export class McpConnection {
  private session = "";
  private nextId = 1;
  private readonly url: URL;
  private readonly token: string;
  constructor(
    private config: Pick<McpSkill, "endpoint" | "tokenEnv">,
    private authorize?: () => Promise<void>,
  ) {
    this.url = endpointURL(config.endpoint);
    this.token = config.tokenEnv ? (process.env[config.tokenEnv] ?? "") : "";
    if (config.tokenEnv && !this.token) throw failure();
    if (/[\r\n]/.test(this.token)) throw failure();
  }
  private async post(
    method: string,
    params: object,
    notification = false,
    remove = false,
  ): Promise<any> {
    const id = this.nextId++;
    let dnsTimer: ReturnType<typeof setTimeout> | undefined;
    const addresses = await Promise.race([
      lookup(this.url.hostname, { all: true, family: 4 }),
      new Promise<never>((_, reject) => {
        dnsTimer = setTimeout(() => reject(failure()), 5000);
      }),
    ]).finally(() => clearTimeout(dnsTimer));
    if (!addresses.length || addresses.some((a) => !publicIPv4(a.address)))
      throw failure();
    const address = addresses[0]!.address;
    if (method === "tools/call") await this.authorize?.();
    const payload = remove
      ? ""
      : JSON.stringify({
          jsonrpc: "2.0",
          ...(notification ? {} : { id }),
          method,
          params,
        });
    if (Buffer.byteLength(payload) > 32000) throw failure();
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (error?: unknown, value?: unknown) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        req.destroy();
        error ? reject(failure()) : resolve(value);
      };
      const req = request(
        this.url,
        {
          method: remove ? "DELETE" : "POST",
          agent: false,
          family: 4,
          // Pin the socket to the checked address; TLS still checks the original hostname.
          lookup: (_host, _options, cb) => cb(null, address, 4),
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "content-length": Buffer.byteLength(payload),
            "MCP-Protocol-Version": "2025-11-25",
            ...(this.session ? { "Mcp-Session-Id": this.session } : {}),
            ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
          },
        },
        (res) => {
          if (res.statusCode && res.statusCode >= 300) {
            res.resume();
            finish(failure());
            return;
          }
          if (notification) {
            res.resume();
            finish(undefined, {});
            return;
          }
          const session = res.headers["mcp-session-id"];
          if (
            typeof session === "string" &&
            /^[\x21-\x7e]{1,256}$/.test(session)
          )
            this.session = session;
          const type = String(res.headers["content-type"] ?? "");
          if (
            !type.includes("application/json") &&
            !type.includes("text/event-stream")
          ) {
            finish(failure());
            return;
          }
          let text = "",
            size = 0;
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            size += Buffer.byteLength(chunk);
            if (size > 262144) {
              finish(failure());
              return;
            }
            text += chunk;
            const response = rpcResult(text, type, id);
            if (response)
              finish(response.error ? failure() : undefined, response.result);
          });
          res.on("end", () => {
            if (!done) finish(failure());
          });
          res.on("error", finish);
        },
      );
      const timer = setTimeout(() => finish(failure()), 12000);
      req.on("error", finish);
      req.end(payload);
    });
  }
  async connect() {
    const result = await this.post("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "island-residents", version: "1.0.0" },
    });
    if (result?.protocolVersion !== "2025-11-25" || !result.capabilities?.tools)
      throw failure();
    await this.post("notifications/initialized", {}, true);
  }
  async close() {
    if (!this.session) return;
    try {
      await this.post("", {}, true, true);
    } catch {
      /* Servers may not support DELETE. */
    }
    this.session = "";
  }
  async tools(): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 4; page++) {
      const result = await this.post("tools/list", cursor ? { cursor } : {});
      if (!Array.isArray(result?.tools)) throw failure();
      if (this.token && JSON.stringify(result).includes(this.token))
        throw failure();
      for (const t of result.tools) {
        if (
          typeof t.name !== "string" ||
          !/^[a-zA-Z0-9_.-]{1,128}$/.test(t.name) ||
          !t.inputSchema ||
          t.inputSchema.type !== "object"
        )
          throw failure();
        if (JSON.stringify(t.inputSchema).length > 12000) throw failure();
        tools.push({
          name: t.name,
          description:
            typeof t.description === "string"
              ? t.description.slice(0, 500)
              : "",
          inputSchema: t.inputSchema,
          annotations: t.annotations,
          execution: t.execution,
        });
      }
      if (tools.length > 100) throw failure();
      if (!result.nextCursor) return tools;
      if (
        typeof result.nextCursor !== "string" ||
        result.nextCursor.length > 1000
      )
        throw failure();
      cursor = result.nextCursor;
    }
    throw failure();
  }
  async call(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await this.post("tools/call", { name, arguments: args });
    if (result?.isError || !Array.isArray(result?.content)) throw failure();
    // No embedded resources, URLs or media are fetched. Only bounded text reaches the model.
    let text = result.content
      .filter((c: any) => c.type === "text" && typeof c.text === "string")
      .map((c: any) => c.text)
      .join("\n");
    if (this.token) text = text.split(this.token).join("[凭据已隐藏]");
    return text.slice(0, 4000) || "工具执行完成，没有文字结果。";
  }
}
