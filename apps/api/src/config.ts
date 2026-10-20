/** LLM provider settings for the library tutor (智谱 GLM by default).
 *  Null when LLM_API_KEY is unset — the tutor then answers "not here". */
export interface TutorConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  ttsModel: string;
  ttsVoice: string | null;
  ttsBaseUrl?: string;
  ttsApiKey?: string;
}
export interface Config {
  databaseUrl: string;
  origin: string;
  /** Browser origins allowed to make state-changing requests. */
  origins: string[];
  production: boolean;
  devAuth: boolean;
  port: number;
  host: string;
  websiteId: string;
  websiteSecret: string;
  h5Id: string;
  h5Secret: string;
  platformId: string;
  llm: TutorConfig | null;
  /** AI 工坊 (aiai.ac) generation provider; null when no key is set. */
  aiai: {
    baseUrl: string;
    apiKey: string;
    imageModel: string;
    videoModel: string;
  } | null;
  /** Development-account subjects that get the admin role on login. */
  adminSubjects: string[];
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
  // The game (5178) and the admin console (5179) are separate origins;
  // EXTRA_ORIGINS adds more in production.
  const origins = [
    ...new Set(
      [
        origin,
        ...(process.env.EXTRA_ORIGINS ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        ...(production
          ? []
          : [
              "http://127.0.0.1:5179",
              "http://localhost:5179",
              "http://127.0.0.1:5178",
              "http://localhost:5178",
            ]),
      ].filter((o) => o === new URL(o).origin),
    ),
  ];
  return {
    databaseUrl: process.env.DATABASE_URL,
    origin,
    origins,
    production,
    devAuth: !production && process.env.DEV_AUTH_ENABLED === "true",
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
           *  the chat credentials when unset. */
          ttsBaseUrl: process.env.TTS_BASE_URL,
          ttsApiKey: process.env.TTS_API_KEY,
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
  };
}
export const CONFIG = Symbol("CONFIG");
