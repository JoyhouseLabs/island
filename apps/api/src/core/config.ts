import { loadAgora, type AgoraConfig } from "../reading/agora.js";
import { loadWechatPay, type WechatPayConfig } from "../payments/wechat-pay-config.js";
/** LLM provider settings for the library tutor (智谱 GLM by default).
 *  A local text-only provider is explicitly selected by the site. */
export interface TutorConfig {
  localText?:boolean;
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
  guidedVoice?: AgoraConfig | null;
  wechatPay?: WechatPayConfig | null;
  databaseUrl: string;
  origin: string;
  /** Browser origins allowed to make state-changing requests. */
  origins: string[];
  production: boolean;
  devAuth: boolean;
  joyhouseOAuth?: { origin: string; clientId: string } | null;
  /** Signing up and logging in with an email address and a password; null
   *  unless EMAIL_AUTH_ENABLED is "true". */
  emailAuth: EmailAuthConfig | null;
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
/** The site operator chooses the endpoint. Content and persona overrides
 * cannot change the approved model, supply a URL or select a fallback. */
export function localTextConfig(env:NodeJS.ProcessEnv):TutorConfig {
  const model=env.LOCAL_TEXT_MODEL?.trim();
  if(!model || !/^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,119}$/.test(model) || /(?:-|:)cloud$/i.test(model))
    throw Error("LOCAL_TEXT_MODEL must name an installed model");
  const url=new URL(env.LOCAL_TEXT_URL || "http://127.0.0.1:11434/v1");
  const loopback=["127.0.0.1","[::1]","localhost"].includes(url.hostname);
  const privateIP=/^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(url.hostname);
  if(url.username||url.password||url.hash||url.search||(!loopback&&!privateIP)||
     (url.protocol!=="https:" && !(loopback && url.protocol==="http:")))
    throw Error("LOCAL_TEXT_URL requires loopback or HTTPS on a private IP");
  return {localText:true,baseUrl:url.href.replace(/\/+$/,""),model,
    apiKey:env.LOCAL_TEXT_TOKEN||"",ttsModel:"",ttsVoice:null,ttsProvider:"openai"};
}

export function loadConfig(): Config {
  const mode=process.env.TEXT_PROVIDER??"configured";
  if(!["configured","off","local"].includes(mode))throw Error("Invalid TEXT_PROVIDER");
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
  const emailAuth = loadEmailAuth();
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
  return {
    guidedVoice: loadAgora(process.env),
    wechatPay: loadWechatPay(origin),
    databaseUrl: process.env.DATABASE_URL,
    origin,
    origins,
    production,
    devAuth: !production && process.env.DEV_AUTH_ENABLED === "true",
    joyhouseOAuth,
    emailAuth,
    port: Number(process.env.PORT ?? 3001),
    host: process.env.HOST ?? "127.0.0.1",
    websiteId: process.env.WECHAT_WEBSITE_APP_ID ?? "",
    websiteSecret: process.env.WECHAT_WEBSITE_APP_SECRET ?? "",
    h5Id: process.env.WECHAT_H5_APP_ID ?? "",
    h5Secret: process.env.WECHAT_H5_APP_SECRET ?? "",
    platformId: process.env.WECHAT_PLATFORM_ACCOUNT_ID ?? "",
    llm: mode==="off"?null:mode==="local"?localTextConfig(process.env):process.env.LLM_API_KEY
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
/** Signing up and logging in with an email address and a password, which
 *  needs no WeChat. Off until EMAIL_AUTH_ENABLED is "true". A mail server is
 *  optional: with one, an address is confirmed by mail and a forgotten
 *  password is reset by mail; without one, neither, and nothing is ever sent. */
export interface EmailAuthConfig {
  /** The mail server as the mailer takes it: smtps:// connects over TLS from
   *  the start, smtp:// to another machine must offer STARTTLS, and smtp:// to
   *  this machine may stay in clear text. Null when there is none. */
  smtp: {
    host: string;
    port: number;
    secure: boolean;
    requireTLS: boolean;
    auth: { user: string; pass: string } | undefined;
  } | null;
  /** The sender, as `"心灵家园 <no-reply@example.com>"`; empty without a mail server. */
  from: string;
}
function loadEmailAuth(): EmailAuthConfig | null {
  if (process.env.EMAIL_AUTH_ENABLED !== "true") return null;
  const from = process.env.EMAIL_FROM?.trim() ?? "",
    raw = process.env.SMTP_URL?.trim();
  if (!raw) {
    if (from)
      throw new Error(
        "EMAIL_FROM is set but SMTP_URL is not, so nothing could be sent from it.",
      );
    return { smtp: null, from: "" };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(
      "SMTP_URL must be a URL such as smtp://user:pass@smtp.example.com:465",
    );
  }
  if (
    !["smtp:", "smtps:"].includes(url.protocol) ||
    !url.port ||
    (url.pathname !== "" && url.pathname !== "/") ||
    url.search ||
    url.hash
  )
    throw new Error(
      "SMTP_URL must be smtp:// or smtps:// with an explicit port, such as smtp://user:pass@smtp.example.com:465",
    );
  if (!from)
    throw new Error(
      "EMAIL_FROM is required when SMTP_URL is set: the address the mail comes from.",
    );
  if (!/<[^\s<>@]+@[^\s<>@]+>$/.test(from))
    throw new Error(
      'EMAIL_FROM must end with an address in angle brackets, such as "心灵家园 <no-reply@example.com>"',
    );
  // A mail server on another machine is reached over TLS only: smtps:// from
  // the start, or smtp:// with STARTTLS required. In clear text, only a local
  // one, such as a relay on the same host.
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const user = decodeURIComponent(url.username),
    pass = decodeURIComponent(url.password);
  return {
    smtp: {
      host: url.hostname,
      port: Number(url.port),
      secure: url.protocol === "smtps:",
      requireTLS: url.protocol === "smtp:" && !local,
      auth: user ? { user, pass } : undefined,
    },
    from,
  };
}
export const CONFIG = Symbol("CONFIG");
