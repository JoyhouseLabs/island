import { Inject, Injectable, Logger } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { ServerResponse } from "node:http";
import { CONFIG, type Config, type TutorConfig } from "./config.js";
import { ApiError } from "./errors.js";

/** In-memory sliding-window rate limiter. Single-process only: fine for
 *  local/dev; a multi-instance deploy would move this to Redis. */
export class SlidingWindow {
  private hits = new Map<string, number[]>();
  /** The uses of `key` inside the window, having dropped the older ones. */
  private recent(key: string, windowMs: number) {
    const now = Date.now();
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < windowMs);
    this.hits.set(key, list);
    return list;
  }
  /** Whether `key` may be used once more, counting nothing. */
  peek(key: string, limit: number, windowMs: number): boolean {
    return this.recent(key, windowMs).length < limit;
  }
  /** Count one use of `key`. For a limit on failures, look with `peek`
   *  first and record only what failed. */
  record(key: string) {
    const list = this.hits.get(key) ?? [];
    list.push(Date.now());
    this.hits.set(key, list);
  }
  allow(key: string, limit: number, windowMs: number): boolean {
    const now = Date.now();
    if (this.hits.size > 1000)
      for (const [k, list] of this.hits)
        if (list.every((t) => now - t >= windowMs)) this.hits.delete(k);
    if (!this.peek(key, limit, windowMs)) return false;
    this.record(key);
    return true;
  }
}

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};
export type ChatOptions = {
  responseFormat?:object;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  /** Per-speaker model on the same provider; blank falls back to the
   *  global LLM_MODEL. */
  model?: string;
  /** Receives the full assembled answer just before the done event. */
  onFinish?: (text: string, finish: string) => void;
};

function sseSend(raw: ServerResponse, event: string, data: unknown) {
  raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** The one provider client behind every island conversation: the library
 *  tutor, admin-configured animal companions, future narrators. */
@Injectable()
export class LlmService {
  private readonly logger = new Logger(LlmService.name);
  constructor(@Inject(CONFIG) private config: Config) {}
  get available() {
    return !!this.config.llm;
  }
  get speechAvailable(){return this.available && !this.config.llm?.localText;}
  get model() {
    return this.config.llm?.model ?? null;
  }
  require(): TutorConfig {
    const llm = this.config.llm;
    if (!llm)
      throw new ApiError(
        503,
        "INTELLIGENCE_NOT_CONFIGURED",
        "这位伙伴暂时听不清你说话。（服务端未配置 LLM_API_KEY）",
      );
    return llm;
  }
  /** Keep provider payloads (which can echo keys or prompts) out of logs and UI. */
  private upstreamFailure(
    response: Response,
    llm: TutorConfig,
    model: string,
  ): ApiError {
    this.logger.warn(
      JSON.stringify({
        event: "llm_upstream_rejected",
        status: response.status,
        provider: new URL(llm.baseUrl).hostname,
        model,
      }),
    );
    // Release the response stream without reading or logging the error body.
    void response.body?.cancel().catch(() => {});
    if (response.status === 401 || response.status === 403)
      return new ApiError(
        503,
        "LLM_AUTH_FAILED",
        "对话服务暂时连不上，请联系管理员检查模型服务配置。",
      );
    if (response.status === 402)
      return new ApiError(
        503,
        "LLM_QUOTA_EXHAUSTED",
        "对话服务暂时没有可用额度，请联系管理员。",
      );
    if (response.status === 429)
      return new ApiError(
        503,
        "LLM_RATE_LIMITED",
        "伙伴现在有点忙，稍等一会儿再聊。",
      );
    if ([400, 404, 422].includes(response.status))
      return new ApiError(
        502,
        "LLM_REQUEST_REJECTED",
        "对话服务的配置需要检查，请联系管理员。",
      );
    return new ApiError(
      502,
      "LLM_UPSTREAM",
      "对话服务暂时没有回应，稍后再试。",
    );
  }
  /** Streams an OpenAI-compatible chat completion to the client as SSE. */
  async streamChat(
    req: FastifyRequest,
    reply: FastifyReply,
    options: ChatOptions,
  ): Promise<void> {
    const llm = this.require();
    const upstreamAbort = new AbortController();
    // IncomingMessage.close also fires when the request body completes.
    // It is the response socket closing early that cancels generation.
    reply.raw.once("close",()=>{if(!reply.raw.writableEnded)upstreamAbort.abort()});
    const payload: Record<string, unknown> = {
      model: llm.localText?llm.model:options.model || llm.model,
      stream: true,
      temperature: options.temperature ?? 0.7,
      max_tokens: options.maxTokens ?? 600,
      messages: options.messages,
    };
    // DeepSeek's V4 models default to thinking mode, which streams nothing
    // for seconds while the model reasons; disable it so the first word
    // reaches the child quickly. Gated on hostname because other providers
    // may reject unknown fields.
    if (new URL(llm.baseUrl).hostname.includes("deepseek"))
      payload.thinking = { type: "disabled" };
    let upstream: Response;
    try {
      upstream = await fetch(`${llm.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          ...(llm.apiKey?{authorization: `Bearer ${llm.apiKey}`}:{}),
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
        redirect: llm.localText ? "error" : "follow",
        signal: AbortSignal.any([upstreamAbort.signal,AbortSignal.timeout(90000)]),
      });
    } catch {
      throw new ApiError(502, "LLM_UPSTREAM", "话音一时传不过来，稍后再试。");
    }
    if (!upstream.ok)
      throw this.upstreamFailure(upstream, llm, options.model || llm.model);
    if (!upstream.body)
      throw new ApiError(502, "LLM_UPSTREAM", "话音一时传不过来，稍后再试。");
    // From here the reply is ours: hijack and speak SSE only.
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
      connection: "keep-alive",
    });
    let text = "",
      finish = "stop";
    try {
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let split: number;
        while ((split = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          for (const line of frame.split("\n")) {
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            try {
              const json = JSON.parse(data) as {
                choices?: Array<{
                  delta?: { content?: unknown };
                  message?: { content?: unknown };
                  finish_reason?: unknown;
                }>;
              };
              const choice = json.choices?.[0];
              const delta = choice?.delta?.content ?? choice?.message?.content;
              if (typeof delta === "string" && delta) {
                text += delta;
                sseSend(raw, "delta", { text: delta });
              }
              if (
                typeof choice?.finish_reason === "string" &&
                choice.finish_reason
              )
                finish = choice.finish_reason;
            } catch {
              /* Provider sent a partial JSON line; the next chunk completes it. */
            }
          }
        }
      }
      if(upstreamAbort.signal.aborted || raw.destroyed)return;
      options.onFinish?.(text, finish);
      sseSend(raw, "done", { finish });
    } catch {
      if (!raw.writableEnded)
        sseSend(raw, "error", {
          code: "LLM_UPSTREAM",
          message: "话说到一半断了，再问一次试试。",
        });
    } finally {
      raw.end();
    }
  }
  /** One-shot completion (no SSE) for background work like summarizing. */
  async completion(options: ChatOptions): Promise<string> {
    const llm = this.require();
    const response = await fetch(`${llm.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        ...(llm.apiKey?{authorization: `Bearer ${llm.apiKey}`}:{}),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: llm.localText?llm.model:options.model || llm.model,
        ...(new URL(llm.baseUrl).hostname.includes("deepseek")
          ? { thinking: { type: "disabled" } }
          : {}),
        temperature: options.temperature ?? 0.3,
        max_tokens: options.maxTokens ?? 400,
        ...(options.responseFormat?{response_format:options.responseFormat}:{}),
        messages: options.messages,
      }),
      redirect:llm.localText?"error":"follow",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok)
      throw this.upstreamFailure(response, llm, options.model || llm.model);
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    return typeof content === "string" ? content : "";
  }
}
