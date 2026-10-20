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
  npcChatRequestSchema,
  type AnimalConfig,
  type IntelligenceStatus,
} from "@island/contracts";
import { AuthService } from "./auth.js";
import { Database } from "./database.js";
import { ContentService } from "./content.js";
import { LlmService, SlidingWindow, type ChatMessage } from "./llm.js";
import { ApiError } from "./errors.js";

const CHAT_LIMIT = { count: 20, windowMs: 60_000 };
/** How many recent turns ride along as context; older ones live in the summary. */
const CONTEXT_TURNS = 12;
/** Refresh the rolling memory summary after this many new exchanges. */
const SUMMARY_EVERY = 6;

type Persona = NonNullable<AnimalConfig["persona"]>;

function npcSystemPrompt(
  animal: AnimalConfig,
  persona: Persona,
  env: { weather: string; season: string; hour: number } | undefined,
  summary: string,
): string {
  const weatherName: Record<string, string> = {
    sun: "晴天",
    rain: "下着小雨",
    thunder: "雷雨",
    wind: "刮大风",
  };
  const seasonName: Record<string, string> = {
    spring: "春天",
    summer: "夏天",
    autumn: "秋天",
    winter: "冬天",
  };
  const scene = [
    env
      ? `现在岛上是${seasonName[env.season] ?? env.season}，${weatherName[env.weather] ?? env.weather}，${env.hour < 6 || env.hour > 19 ? "夜晚" : "白天"}。`
      : "",
    summary
      ? `关于这个孩子，你记得：${summary}`
      : "你们还不太熟，这是你们真正开始聊天。",
  ]
    .filter(Boolean)
    .join("\n");
  return [
    `你是「${animal.name}」，孩子小岛上的一只动物伙伴。孩子大约 6 到 12 岁。`,
    animal.species === "custom" ? "" : `你的样子是一只${speciesName(animal.species)}。`,
    "你的人设（要自然地体现，不要背诵）：",
    `- 性格：${persona.temperament || "温和、好奇"}`,
    `- 说话口吻：${persona.speechStyle || "句子短短的，温柔，有耐心"}`,
    `- 喜欢：${persona.likes || "岛上的日常生活"}`,
    "",
    "规则：",
    "- 始终用简体中文，扮演这只动物，不提“模型”“程序”这些词。",
    "- 句子短，语气温柔，像面对面轻声讲话；一次不超过 120 字。",
    "- 记得你们聊过的事，接着上文说，不重复自我介绍。",
    "- 可以聊岛上的天气、季节、植物和小小的感受，也可以听孩子说心里话。",
    "- 不吓唬孩子，不聊恐怖、暴力或大人的话题；孩子说难过的事时先安慰。",
    "- 不询问孩子的姓名、住址、学校等个人信息，也不要留联系方式。",
    "- 遇到奇怪的要求就温和地岔开，回到陪伴和玩耍。",
    "",
    scene,
  ]
    .filter(Boolean)
    .join("\n");
}

function speciesName(species: AnimalConfig["species"]) {
  return (
    {
      fox: "狐狸",
      panda: "熊猫",
      giraffe: "长颈鹿",
      wolf: "狼",
    } as Record<string, string>
  )[species];
}

@Injectable()
export class NpcService {
  private limits = new SlidingWindow();
  constructor(
    @Inject(Database) private db: Database,
    @Inject(AuthService) private auth: AuthService,
    @Inject(ContentService) private content: ContentService,
    @Inject(LlmService) private llm: LlmService,
  ) {}
  status(): IntelligenceStatus {
    return {
      tutor: this.llm.available,
      npc: this.llm.available,
      speech: this.llm.available,
      model: this.llm.model,
    };
  }
  /** Animals entitled to the deep-chat option: published with a persona. */
  private async speaker(speakerId: string) {
    const animal = await this.content.animalById(speakerId);
    if (!animal)
      throw new ApiError(404, "NPC_NOT_FOUND", "这位伙伴暂时不在岛上。");
    if (!animal.persona)
      throw new ApiError(
        400,
        "NPC_NO_PERSONA",
        "这位伙伴还不太会说话，先在管理台给它写一份人设吧。",
      );
    return { animal, persona: animal.persona };
  }
  /** Memory row per (user, speaker); the seed varies each friendship. */
  private async memory(userId: string, speakerId: string) {
    await this.db.pool.query(
      `INSERT INTO npc_memories(user_id,speaker_id,seed)
       VALUES($1,$2,floor(random()*10000)::int) ON CONFLICT DO NOTHING`,
      [userId, speakerId],
    );
    const { rows } = await this.db.pool.query(
      "SELECT summary,seed FROM npc_memories WHERE user_id=$1 AND speaker_id=$2",
      [userId, speakerId],
    );
    return rows[0] as { summary: string; seed: number };
  }
  private async recentTurns(userId: string, speakerId: string) {
    const { rows } = await this.db.pool.query(
      `SELECT role,content FROM (
         SELECT role,content,created_at FROM npc_messages
         WHERE user_id=$1 AND speaker_id=$2 ORDER BY created_at DESC LIMIT $3
       ) recent ORDER BY created_at ASC`,
      [userId, speakerId, CONTEXT_TURNS],
    );
    return rows.map((m) => ({
      role: m.role as "user" | "assistant",
      content: m.content as string,
    }));
  }
  async chat(
    req: FastifyRequest,
    reply: FastifyReply,
    body: unknown,
  ): Promise<void> {
    const parsed = npcChatRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(
        400,
        "INVALID_NPC_REQUEST",
        "这句话伙伴没听清，再说一遍试试。",
      );
    const { animal, persona } = await this.speaker(parsed.data.speakerId);
    this.llm.require();
    let user: { id: string } | null = null;
    try {
      user = await this.auth.current(req);
    } catch {
      user = null;
    }
    const subject = user ? `user:${user.id}` : `guest:${req.ip}`;
    if (
      !this.limits.allow(`npc:${subject}`, CHAT_LIMIT.count, CHAT_LIMIT.windowMs)
    )
      throw new ApiError(429, "NPC_BUSY", "伙伴想歇一口气，稍后再聊。");
    const memory = user ? await this.memory(user.id, animal.id) : null;
    const history = user ? await this.recentTurns(user.id, animal.id) : [];
    const messages: ChatMessage[] = [
      {
        role: "system",
        content: npcSystemPrompt(
          animal,
          persona,
          parsed.data.env,
          memory?.summary ?? "",
        ),
      },
      ...history,
      { role: "user", content: parsed.data.message },
    ];
    await this.llm.streamChat(req, reply, {
      temperature: 0.8,
      maxTokens: 400,
      messages,
      onFinish: (text) => {
        if (!user || !text) return;
        // Persist the exchange, then occasionally roll it into the summary.
        void this.db.pool
          .query(
            "INSERT INTO npc_messages(user_id,speaker_id,role,content,created_at) VALUES($1,$2,'user',$3,now()),($1,$2,'assistant',$4,now()+interval '1 millisecond')",
            [user.id, animal.id, parsed.data.message, text],
          )
          .then(() =>
            this.db.pool.query(
              "SELECT count(*)::int AS n FROM npc_messages WHERE user_id=$1 AND speaker_id=$2",
              [user.id, animal.id],
            ),
          )
          .then(({ rows }) => {
            if ((rows[0] as { n: number }).n % (SUMMARY_EVERY * 2) === 0)
              return this.summarize(user!.id, animal);
          })
          .catch(() => {
            /* Memory saving must never break the chat itself. */
          });
      },
    });
  }
  /** Rolls recent turns into the per-account summary (best effort). */
  private async summarize(userId: string, animal: AnimalConfig) {
    const { rows } = await this.db.pool.query(
      "SELECT role,content FROM npc_messages WHERE user_id=$1 AND speaker_id=$2 ORDER BY created_at DESC LIMIT 24",
      [userId, animal.id],
    );
    if (!rows.length) return;
    const transcript = rows
      .reverse()
      .map(
        (m) =>
          `${m.role === "user" ? "孩子" : animal.name}：${(m.content as string).slice(0, 200)}`,
      )
      .join("\n");
    const text = await this.llm.completion({
      temperature: 0.2,
      maxTokens: 300,
      messages: [
        {
          role: "system",
          content:
            "你在为一只儿童岛屿游戏里的动物伙伴整理记忆。把下面这段对话压缩成不超过 150 字的第三人称摘要，只保留关于这个孩子的重要事实（喜欢什么、在意什么、聊过什么约定、情绪），不要评价，用逗号分隔短句。",
        },
        { role: "user", content: transcript },
      ],
    });
    if (text)
      await this.db.pool.query(
        "UPDATE npc_memories SET summary=$3, updated_at=now() WHERE user_id=$1 AND speaker_id=$2",
        [userId, animal.id, text.trim().slice(0, 600)],
      );
  }
}

@Controller("npc")
export class NpcController {
  constructor(@Inject(NpcService) private npc: NpcService) {}
  @Post("chat") async chat(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Body() body: unknown,
  ) {
    await this.npc.chat(req, reply, body);
  }
}

@Controller("intelligence")
export class IntelligenceController {
  constructor(@Inject(NpcService) private npc: NpcService) {}
  @Get("status") status(): IntelligenceStatus {
    return this.npc.status();
  }
}
