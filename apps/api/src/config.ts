import { loadWechatPay, type WechatPayConfig } from "./wechat-pay-config.js";
/** LLM provider settings for the library tutor (智谱 GLM by default).
 *  Null when LLM_API_KEY is unset — the tutor then answers "not here". */
export interface TutorConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  ttsModel: string;
  ttsVoice: string | null;
  /** Which upstream shape /audio/speech requests use. */
  ttsProvider: "openai" | "dashscope";
  ttsBaseUrl?: string;
  ttsApiKey?: string;
}
/** Alibaba DashScope speech recognition for voice dialogue. Null when
 *  ASR_API_KEY is unset — the client then hides the mic button. */
export interface AsrConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}
export interface Config {
  physicsEnabled?: boolean;
  physicsMaxRooms?: number;
  physicsMaintenance?: boolean;
  legacyWorldWritesDisabled?: boolean;
  wechatPay?: WechatPayConfig | null;
  databaseUrl: string;
  origin: string;
  /** Browser origins allowed to make state-changing requests. */
  origins: string[];
  production: boolean;
  devAuth: boolean;
  joyhouseOAuth?: { origin: string; clientId: string } | null;
  port: number;
  host: string;
  websiteId: string;
  websiteSecret: string;
  h5Id: string;
  h5Secret: string;
  platformId: string;
  llm: TutorConfig | null;
  /** Alibaba DashScope speech recognition; null when no key is set. */
  asr: AsrConfig | null;
  /** AI 工坊 (aiai.ac) generation provider; null when no key is set. */
  aiai: {
    baseUrl: string;
    apiKey: string;
    imageModel: string;
    videoModel: string;
  } | null;
  /** Development-account subjects that get the admin role on login. */
  adminSubjects: string[];
  /** Browser origins allowed to call /api/admin. Empty in production until set. */
  adminOrigins: string[];
}
export function loadConfig(): Config {
  const production = process.env.NODE_ENV === "production";
  if (production && process.env.DEV_AUTH_ENABLED === "true")
    throw new Error(
      "Development authentication cannot be enabled in production",
    );
  if (!process.env.DATABASE_URL)
    throw new Error(
      "DATABASE_URL is required. Run pnpm db:local then pnpm db:migrate.",
    );
  const origin = new URL(process.env.PUBLIC_ORIGIN ?? "http://localhost:5178")
    .origin;
  if (production && !origin.startsWith("https://"))
    throw new Error("Production PUBLIC_ORIGIN must use HTTPS");
  const clientId = process.env.JOYHOUSE_OAUTH_CLIENT_ID?.trim();
  let joyhouseOAuth: Config["joyhouseOAuth"] = null;
  if (clientId) {
    const authUrl = new URL(process.env.JOYHOUSE_AUTH_ORIGIN ?? "https://auth.joyhouse.chat");
    if (authUrl.username || authUrl.password || authUrl.search || authUrl.hash || authUrl.pathname !== "/" ||
        (authUrl.protocol !== "https:" && (production || authUrl.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(authUrl.hostname))))
      throw new Error("JOYHOUSE_AUTH_ORIGIN must be an HTTPS origin (loopback HTTP allowed only in development)");
    joyhouseOAuth = { origin: authUrl.origin, clientId };
  }
  const listed = (value: string | undefined) =>
    (value ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((o) => {
        try {
          return o === new URL(o).origin;
        } catch {
          return false;
        }
      });
  // 生产环境必须显式配置。开发时默认只放行管理台的两个本地地址，
  // 游戏页面（5178）不在其中，所以游戏里的会话不能调用管理接口。
  const configuredAdmin = listed(process.env.ADMIN_ORIGINS);
  const adminOrigins = configuredAdmin.length
    ? configuredAdmin
    : production
      ? []
      : ["http://127.0.0.1:5179", "http://localhost:5179"];
  // The game (5178) and the admin console (5179) are separate origins;
  // EXTRA_ORIGINS adds more in production. Admin origins are included so
  // the console's writes pass the same origin check as the game.
  const origins = [
    ...new Set(
      [
        origin,
        ...listed(process.env.EXTRA_ORIGINS),
        ...adminOrigins,
        ...(production
          ? []
          : ["http://127.0.0.1:5178", "http://localhost:5178"]),
      ],
    ),
  ];
  const physicsMaxRooms = Number(process.env.PHYSICS_MAX_ROOMS ?? 2);
  if (!Number.isInteger(physicsMaxRooms) || physicsMaxRooms < 1 || physicsMaxRooms > 8)
    throw new Error("PHYSICS_MAX_ROOMS must be an integer from 1 to 8");
  return {
    physicsEnabled: process.env.PHYSICS_ENABLED === "true",
    physicsMaxRooms,
    physicsMaintenance: process.env.PHYSICS_MAINTENANCE === "true",
    legacyWorldWritesDisabled: process.env.PHYSICS_ENABLED === "true",
    wechatPay: loadWechatPay(origin),
    databaseUrl: process.env.DATABASE_URL,
    origin,
    origins,
    production,
    devAuth: !production && process.env.DEV_AUTH_ENABLED === "true",
    joyhouseOAuth,
    port: Number(process.env.PORT ?? 3001),
    host: process.env.HOST ?? "127.0.0.1",
    websiteId: process.env.WECHAT_WEBSITE_APP_ID ?? "",
    websiteSecret: process.env.WECHAT_WEBSITE_APP_SECRET ?? "",
    h5Id: process.env.WECHAT_H5_APP_ID ?? "",
    h5Secret: process.env.WECHAT_H5_APP_SECRET ?? "",
    platformId: process.env.WECHAT_PLATFORM_ACCOUNT_ID ?? "",
    llm: process.env.LLM_API_KEY
      ? {
          baseUrl:
            process.env.LLM_BASE_URL || "https://open.bigmodel.cn/api/paas/v4",
          apiKey: process.env.LLM_API_KEY,
          model: process.env.LLM_MODEL || "glm-4.6",
          ttsModel: process.env.TTS_MODEL || "glm-tts",
          // Unset voice falls back to the provider's default timbre.
          ttsVoice: process.env.TTS_VOICE || null,
          /** Read-aloud may live on a different provider than chat (e.g.
           *  DeepSeek for chat + a dedicated TTS endpoint). Falls back to
           *  the chat credentials when unset. "dashscope" switches to
           *  Alibaba's native SpeechSynthesizer (cosyvoice). */
          ttsProvider:
            process.env.TTS_PROVIDER === "dashscope" ? "dashscope" : "openai",
          ttsBaseUrl: process.env.TTS_BASE_URL,
          ttsApiKey: process.env.TTS_API_KEY,
        }
      : null,
    asr: process.env.ASR_API_KEY
      ? {
          baseUrl:
            process.env.ASR_BASE_URL ||
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
          apiKey: process.env.ASR_API_KEY,
          model: process.env.ASR_MODEL || "qwen3-asr-flash",
        }
      : null,
    /** AI 工坊 (aiai.ac) generation provider; null when no key is set. */
  aiai: process.env.AIAI_API_KEY
    ? {
        baseUrl: process.env.AIAI_BASE_URL || "https://aiai.ac/api/v1",
        apiKey: process.env.AIAI_API_KEY,
        imageModel: process.env.AIAI_IMAGE_MODEL || "gpt-image-2",
        videoModel: process.env.AIAI_VIDEO_MODEL || "kling-video-v3",
      }
    : null,
  adminSubjects: (process.env.ADMIN_DEV_SUBJECTS ?? "admin")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    adminOrigins,
  };
}
export const CONFIG = Symbol("CONFIG");
