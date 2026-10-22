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
import { CONFIG, type Config } from "./config.js";
import { AuthService } from "./auth.js";
import { ContentService } from "./content.js";
import { LlmService, SlidingWindow } from "./llm.js";
import { ApiError } from "./errors.js";

const CHAT_LIMIT = { count: 20, windowMs: 60_000 };
const SPEECH_LIMIT = { count: 40, windowMs: 30_000 };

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
  /** Logged-in users rate-limit per account; guests fall back to per-IP. */
  private async subject(req: FastifyRequest): Promise<string> {
    try {
      const user = await this.auth.current(req);
      return `user:${user.id}`;
    } catch {
      return `guest:${req.ip}`;
    }
  }
  private async guard(req: FastifyRequest, kind: "chat" | "speech") {
    const subject = await this.subject(req);
    const { count, windowMs } = kind === "chat" ? CHAT_LIMIT : SPEECH_LIMIT;
    if (!this.limits.allow(`${kind}:${subject}`, count, windowMs))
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
          input: parsed.data.text,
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
    const bytes = Buffer.from(await upstream.arrayBuffer());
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
}
