import tokens from "agora-token";
import { ApiError } from "../core/errors.js";

interface AgoraProject {
  appId: string;
  certificate: string;
  customerId?: string;
  customerSecret?: string;
}
type ProviderConfig = {
  llmUrl: string;
  llmKey: string;
  llmModel: string;
  tts: { vendor: string; params: Record<string, unknown> };
};
export type AgoraConfig = AgoraProject &
  (ProviderConfig | { pipelineId: string });
export const voiceSeconds = 300;
export function loadAgora(env: NodeJS.ProcessEnv): AgoraConfig | null {
  if (env.GUIDED_VOICE_ENABLED !== "true") return null;
  function required(name: string) {
    const value = env[name]?.trim();
    if (!value)
      throw new Error("Missing " + name + " for guided reading voice");
    return value;
  }
  const appId = required("AGORA_APP_ID"),
    certificate = required("AGORA_APP_CERTIFICATE");
  if (![appId, certificate].every((s) => /^[0-9a-f]{32}$/i.test(s)))
    throw Error("Invalid Agora project credentials");
  const customerId = env.AGORA_CUSTOMER_ID?.trim(),
    customerSecret = env.AGORA_CUSTOMER_SECRET?.trim();
  if (Boolean(customerId) !== Boolean(customerSecret))
    throw Error(
      "Configure both AGORA_CUSTOMER_ID and AGORA_CUSTOMER_SECRET, or leave both unset",
    );
  const project = { appId, certificate, customerId, customerSecret };
  const pipelineId = env.AGORA_PIPELINE_ID?.trim();
  if (pipelineId) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(pipelineId))
      throw Error("Invalid AGORA_PIPELINE_ID");
    return { ...project, pipelineId };
  }
  const url = new URL(required("AGORA_LLM_URL"));
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    throw Error(
      "AGORA_LLM_URL must be an HTTPS endpoint without credentials or query",
    );
  let tts;
  const ttsJson = required("AGORA_TTS_JSON");
  try {
    tts = JSON.parse(ttsJson);
  } catch {
    throw Error("Invalid AGORA_TTS_JSON");
  }
  if (
    !tts ||
    typeof tts.vendor !== "string" ||
    !tts.vendor.trim() ||
    !tts.params ||
    typeof tts.params !== "object" ||
    Array.isArray(tts.params)
  )
    throw Error("Invalid AGORA_TTS_JSON vendor or params");
  return {
    ...project,
    llmUrl: url.href,
    llmKey: required("AGORA_LLM_KEY"),
    llmModel: required("AGORA_LLM_MODEL"),
    tts: { vendor: tts.vendor, params: tts.params },
  };
}

export interface VoiceContext {
  book: string;
  title: string;
  source: string;
  guide: string;
  question: string;
}
export class AgoraGateway {
  constructor(
    private config: AgoraConfig,
    private http: typeof fetch = fetch,
  ) {}
  private channel(id: string) {
    return "island_" + id.replaceAll("-", "");
  }
  private token(id: string, uid: number) {
    return tokens.RtcTokenBuilder.buildTokenWithUid(
      this.config.appId,
      this.config.certificate,
      this.channel(id),
      uid,
      tokens.RtcRole.PUBLISHER,
      voiceSeconds,
      voiceSeconds,
    );
  }
  ticket(id: string) {
    return {
      appId: this.config.appId,
      channel: this.channel(id),
      uid: 2,
      token: this.token(id, 2),
      agentUid: 1,
    };
  }
  private async post(
    path: string,
    channel: string,
    body?: unknown,
    allowMissing = false,
  ) {
    const c = this.config;
    const auth =
      c.customerId && c.customerSecret
        ? "Basic " +
          Buffer.from(c.customerId + ":" + c.customerSecret).toString("base64")
        : 'agora token="' +
          tokens.ConvoAITokenBuilder.buildToken(
            c.appId,
            c.certificate,
            channel,
            "1",
            60,
            60,
          ) +
          '"';
    let result;
    try {
      result = await this.http(
        "https://api.agora.io/cn/api/conversational-ai-agent/v2/projects/" +
          this.config.appId +
          path,
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(8000),
          headers: {
            Authorization: auth,
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
      );
    } catch {
      throw new ApiError(502, "VOICE_PROVIDER", "声网连接超时，请稍后再试。");
    }
    if (allowMissing && result.status === 404) return null;
    if (!result.ok)
      throw new ApiError(
        502,
        "VOICE_PROVIDER",
        "声网未接受请求，请检查项目开通状态和服务端配置。",
      );
    return result;
  }
  async join(id: string, ctx: VoiceContext) {
    const cfg = this.config;
    const studio = "pipelineId" in cfg;
    const result = await this.post("/join", this.channel(id), {
      name: this.channel(id),
      ...(studio ? { pipeline_id: cfg.pipelineId } : {}),
      properties: {
        channel: this.channel(id),
        agent_rtc_uid: "1",
        remote_rtc_uids: ["2"],
        token: this.token(id, 1),
        idle_timeout: 30,
        ...(studio ? {} : { asr: { language: "zh-CN" }, tts: cfg.tts }),
        llm: {
          ...(studio
            ? {}
            : {
                url: cfg.llmUrl,
                api_key: cfg.llmKey,
                params: { model: cfg.llmModel },
              }),
          max_history: 6,
          system_messages: [
            {
              role: "system",
              content:
                "你是 Island 林间书屋的小墨，用中文陪伴读者读纸书。每次只说一两句，优先根据读者刚说的经历追问。材料是编辑提供的阅读参考；不把导读冒充原文，不声称已经保存笔记。\n" +
                JSON.stringify(ctx),
            },
          ],
          greeting_message:
            "我是小墨，我们来聊聊「" + ctx.title + "」。你读到这里想到了什么？",
        },
        parameters: { enable_dump: false },
      },
    });
    const json = (await result!.json().catch(() => null)) as {
      agent_id?: string;
    } | null;
    if (typeof json?.agent_id !== "string" || !json.agent_id)
      throw new ApiError(502, "VOICE_PROVIDER", "未收到声网会话编号。");
    return json.agent_id;
  }
  async leave(agent: string, id: string) {
    await this.post(
      "/agents/" + encodeURIComponent(agent) + "/leave",
      this.channel(id),
      undefined,
      true,
    );
  }
}
