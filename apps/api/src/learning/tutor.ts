import {
  Body,
  Controller,
  Get,
  Inject,
  Injectable,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  tutorChatRequestSchema,
  tutorSpeechRequestSchema,
  type Book,
  type BookChapter,
  type TutorChatRequest,
  type TutorStatus,
} from "@island/contracts";
import {
  CONFIG,
  type AsrConfig,
  type Config,
  type TutorConfig,
} from "../core/config.js";
import { AuthService } from "../auth/auth.js";
import { ContentService } from "../content/content.js";
import { LlmService, SlidingWindow } from "../core/llm.js";
import { ApiError } from "../core/errors.js";

const CHAT_LIMIT = { count: 20, windowMs: 60_000 };
const SPEECH_LIMIT = { count: 40, windowMs: 30_000 };
const ASR_LIMIT = { count: 20, windowMs: 60_000 };
/** Upload cap for one recording; ~100KB per 30s of opus, so this is ample. */
const ASR_MAX_BYTES = 2 * 1024 * 1024;
/** What MediaRecorder produces across browsers, normalized to the labels
 *  DashScope's ASR accepts (webm on desktop, mp4 on iOS Safari). */
const ASR_MIMES: Record<string, string> = {
  "audio/webm": "audio/webm",
  "video/webm": "audio/webm",
  "audio/mp4": "audio/mp4",
  "audio/x-m4a": "audio/mp4",
  "audio/wav": "audio/wav",
  "audio/mpeg": "audio/mpeg",
  "audio/ogg": "audio/ogg",
};
function normalizeAsrMime(raw: string | undefined): string | null {
  const clean = (raw ?? "").split(";")[0]!.trim().toLowerCase();
  return ASR_MIMES[clean] ?? null;
}

function tutorSystemPrompt(
  req: TutorChatRequest,
  ctx: { book: Book; chapter: BookChapter },
): string {
  const text = ctx.chapter.lines.join("\n").slice(0, 1500);
  const line =
    req.lineIndex == null ? undefined : ctx.chapter.lines[req.lineIndex];
  return [
    "你是「小墨老师」，林间书屋里陪孩子读古书的老师。孩子大约 6 到 12 岁。",
    "规则：",
    "- 始终用简体中文，句子短，语气温柔，像面对面轻声讲话。",
    "- 用孩子听得懂的话解释文言文，难字给出拼音。",
    "- 回答要贴着课文，不编造课文里没有的内容。",
    "- 多鼓励，可以反过来提一个小问题引导孩子思考。",
    "- 不聊与课文无关的话题，遇到无关问题就温和地引回课文。",
    "- 回答一般不超过 200 字，除非孩子要求讲更多。",
    "",
    `当前课文：《${ctx.book.title}》（${ctx.book.author}）· ${ctx.chapter.title}`,
    "课文内容：",
    text,
    line ? `孩子正在看这一句：「${line}」，优先围绕这一句讲解。` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

@Injectable()
export class TutorService {
  private limits = new SlidingWindow();
  constructor(
    @Inject(CONFIG) private config: Config,
    @Inject(AuthService) private auth: AuthService,
    @Inject(ContentService) private content: ContentService,
    @Inject(LlmService) private llm: LlmService,
  ) {}
  status(): TutorStatus {
    return {
      chat: this.llm.available,
      speech: this.llm.available,
      asr: !!this.config.asr,
      model: this.config.llm?.model ?? null,
    };
  }
  private requireLlm() {
    if (!this.config.llm)
      throw new ApiError(
        503,
        "TUTOR_NOT_CONFIGURED",
        "老师暂时不在书屋里。（服务端未配置 LLM_API_KEY）",
      );
    return this.config.llm;
  }
  private requireAsr(): AsrConfig {
    if (!this.config.asr)
      throw new ApiError(
        503,
        "ASR_NOT_CONFIGURED",
        "老师暂时听不清你说话。（服务端未配置 ASR_API_KEY）",
      );
    return this.config.asr;
  }
  /** Logged-in users rate-limit per account; guests fall back to per-IP. */
  private async subject(req: FastifyRequest): Promise<string> {
    try {
      const user = await this.auth.current(req);
      return `user:${user.id}`;
    } catch {
      return `guest:${req.ip}`;
    }
  }
  private async guard(req: FastifyRequest, kind: "chat" | "speech" | "asr") {
    const subject = await this.subject(req);
    const limit = kind === "chat" ? CHAT_LIMIT : kind === "speech" ? SPEECH_LIMIT : ASR_LIMIT;
    if (!this.limits.allow(`${kind}:${subject}`, limit.count, limit.windowMs))
      throw new ApiError(429, "TUTOR_BUSY", "小歇一下，稍后再问问老师吧。");
  }
  /** Streams the lesson-grounded answer; SSE relay lives in LlmService. */
  async chat(
    req: FastifyRequest,
    reply: FastifyReply,
    body: unknown,
  ): Promise<void> {
    const parsed = tutorChatRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(
        400,
        "INVALID_TUTOR_REQUEST",
        "这个问题老师没听清，换一种问法试试。",
      );
    let ownerId: string | null = null;
    try {
      ownerId = (await this.auth.current(req)).id;
    } catch {
      ownerId = null;
    }
    const ctx = await this.content.chapterFor(
      ownerId,
      parsed.data.bookId,
      parsed.data.chapterId,
    );
    if (!ctx) throw new ApiError(404, "LESSON_NOT_FOUND", "课文不存在。");
    this.requireLlm();
    await this.guard(req, "chat");
    await this.llm.streamChat(req, reply, {
      temperature: 0.7,
      maxTokens: 600,
      messages: [
        { role: "system", content: tutorSystemPrompt(parsed.data, ctx) },
        ...parsed.data.history,
        { role: "user", content: parsed.data.question },
      ],
    });
  }
  /** Synthesizes one short passage via the provider TTS endpoint (wav bytes). */
  async speech(
    req: FastifyRequest,
    reply: FastifyReply,
    body: unknown,
  ): Promise<void> {
    const parsed = tutorSpeechRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(
        400,
        "INVALID_TUTOR_REQUEST",
        "这段文字没法朗读，换一句试试。",
      );
    const llm = this.requireLlm();
    await this.guard(req, "speech");
    const voice = parsed.data.voice ?? llm.ttsVoice;
    const bytes =
      llm.ttsProvider === "dashscope"
        ? await this.ttsViaDashscope(llm, parsed.data.text, voice)
        : await this.ttsViaOpenAi(llm, parsed.data.text, voice);
    if (!bytes.length)
      throw new ApiError(
        502,
        "TTS_UPSTREAM",
        "朗读声一时没有出来，稍后再试。",
      );
    reply
      .header("Cache-Control", "no-store")
      .header("Content-Length", String(bytes.length))
      .type("audio/wav");
    reply.send(bytes);
  }
  private async ttsViaOpenAi(
    llm: TutorConfig,
    text: string,
    voice: string | null,
  ): Promise<Buffer> {
    let upstream: Response;
    try {
      upstream = await fetch(`${llm.ttsBaseUrl ?? llm.baseUrl}/audio/speech`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${llm.ttsApiKey ?? llm.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: llm.ttsModel,
          input: text,
          response_format: "wav",
          ...(voice ? { voice } : {}),
        }),
      });
    } catch {
      throw new ApiError(
        502,
        "TTS_UPSTREAM",
        "朗读声一时没有出来，稍后再试。",
      );
    }
    if (!upstream.ok)
      throw new ApiError(
        502,
        "TTS_UPSTREAM",
        "朗读声一时没有出来，稍后再试。",
      );
    return Buffer.from(await upstream.arrayBuffer());
  }
  /** DashScope has no OpenAI-compatible /audio/speech; its native
   *  SpeechSynthesizer answers with a JSON holding a download URL for the
   *  wav, fetched in a second hop. */
  private async ttsViaDashscope(
    llm: TutorConfig,
    text: string,
    voice: string | null,
  ): Promise<Buffer> {
    let upstream: Response;
    try {
      upstream = await fetch(
        `${llm.ttsBaseUrl ?? "https://dashscope.aliyuncs.com"}/api/v1/services/audio/tts/SpeechSynthesizer`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${llm.ttsApiKey ?? llm.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: llm.ttsModel,
            input: {
              text,
              voice: voice || "longanyang",
              format: "wav",
              sample_rate: 24000,
            },
          }),
          signal: AbortSignal.timeout(20_000),
        },
      );
    } catch {
      throw new ApiError(
        502,
        "TTS_UPSTREAM",
        "朗读声一时没有出来，稍后再试。",
      );
    }
    if (!upstream.ok)
      throw new ApiError(
        502,
        "TTS_UPSTREAM",
        "朗读声一时没有出来，稍后再试。",
      );
    const body = (await upstream.json().catch(() => null)) as {
      output?: { audio?: { url?: string } };
    } | null;
    const url = body?.output?.audio?.url;
    if (!url)
      throw new ApiError(
        502,
        "TTS_UPSTREAM",
        "朗读声一时没有出来，稍后再试。",
      );
    let audio: Response;
    try {
      audio = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new ApiError(
        502,
        "TTS_UPSTREAM",
        "朗读声一时没有出来，稍后再试。",
      );
    }
    if (!audio.ok)
      throw new ApiError(
        502,
        "TTS_UPSTREAM",
        "朗读声一时没有出来，稍后再试。",
      );
    return Buffer.from(await audio.arrayBuffer());
  }
  /** Voice dialogue input: browsers post a MediaRecorder blob, which we
   *  relay to DashScope's ASR (an OpenAI-compatible chat endpoint that
   *  takes base64 audio) and hand back the recognized text. */
  async asr(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    const asr = this.requireAsr();
    await this.guard(req, "asr");
    const file = await req.file();
    if (!file)
      throw new ApiError(
        400,
        "INVALID_ASR_REQUEST",
        "没有收到声音，再按一次麦克风试试。",
      );
    const mime = normalizeAsrMime(file.mimetype);
    if (!mime)
      throw new ApiError(
        415,
        "UNSUPPORTED_AUDIO",
        "这段声音的格式没法识别，换 Chrome 或 Safari 试试。",
      );
    const bytes = await file.toBuffer();
    if (!bytes.length)
      throw new ApiError(
        400,
        "INVALID_ASR_REQUEST",
        "没有收到声音，再按一次麦克风试试。",
      );
    if (bytes.length > ASR_MAX_BYTES)
      throw new ApiError(413, "AUDIO_TOO_LONG", "这段声音有点长，说短一点试试。");
    let upstream: Response;
    try {
      upstream = await fetch(`${asr.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${asr.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: asr.model,
          stream: false,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "input_audio",
                  input_audio: {
                    data: `data:${mime};base64,${bytes.toString("base64")}`,
                  },
                },
              ],
            },
          ],
          asr_options: { language: "zh", enable_itn: true },
        }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new ApiError(502, "ASR_UPSTREAM", "没听清，再说一次试试。");
    }
    if (!upstream.ok)
      throw new ApiError(502, "ASR_UPSTREAM", "没听清，再说一次试试。");
    const body = (await upstream.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    } | null;
    const text = body?.choices?.[0]?.message?.content;
    if (typeof text !== "string")
      throw new ApiError(502, "ASR_UPSTREAM", "没听清，再说一次试试。");
    reply.header("Cache-Control", "no-store");
    reply.status(200);
    reply.send({ text });
  }
}
@Controller("tutor")
export class TutorController {
  constructor(@Inject(TutorService) private tutor: TutorService) {}
  @Get("status") status(): TutorStatus {
    return this.tutor.status();
  }
  @Post("chat") async chat(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Body() body: unknown,
  ) {
    await this.tutor.chat(req, reply, body);
  }
  @Post("speech") async speech(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Body() body: unknown,
  ) {
    await this.tutor.speech(req, reply, body);
  }
  @Post("asr") async asr(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    await this.tutor.asr(req, reply);
  }
}
