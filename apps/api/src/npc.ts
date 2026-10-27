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
  builtinPersonas,
  speciesLabels,
  CHILD_SAFETY_RULES,
  worldSchema,
  type IntelligenceStatus,
  type SpeakerProfile,
} from "@island/contracts";
import { residents } from "@island/world-core";
import { AuthService } from "./auth.js";
import { Database } from "./database.js";
import { ContentService } from "./content.js";
import { WorldsService } from "./worlds.js";
import { CONFIG, type Config } from "./config.js";
import { requireFeature } from "./features.js";
import { LlmService, SlidingWindow, type ChatMessage } from "./llm.js";
import { ApiError } from "./errors.js";

const CHAT_LIMIT = { count: 20, windowMs: 60_000 };
/** How many recent turns ride along as context; older ones live in the summary. */
const CONTEXT_TURNS = 12;
/** Refresh the rolling memory summary after this many new exchanges. */
const SUMMARY_EVERY = 6;

/** Chinese names per species, from the contracts species registry. */
const speciesNames = speciesLabels as Record<string, string>;

/** The sign's fixed chatty persona; what the sign itself says comes from
 *  its own four lines and rides along as "knows". */
const signPersona = {
  temperament: "热心的路边讲解员，爱出小谜语",
  speechStyle: "慢悠悠念出牌子上的字，喜欢说“你猜怎么着”",
  likes: "路过停下来读它的孩子、风、新写的字",
};

function speakerSystemPrompt(
  profile: SpeakerProfile,
  env:
    | { weather: string; season?: string; hour: number }
    | undefined,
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
  const intro =
    profile.role === "device"
      ? `你是「${profile.name}」，孩子小岛上${profile.appearance}。孩子大约 6 到 12 岁。`
      : `你是「${profile.name}」，孩子小岛上的一只动物伙伴，${profile.appearance}。孩子大约 6 到 12 岁。`;
  const scene = [
    env
      ? `现在岛上${env.season ? `是${seasonName[env.season] ?? env.season}，` : ""}${weatherName[env.weather] ?? env.weather}，${env.hour < 6 || env.hour > 19 ? "夜晚" : "白天"}。`
      : "",
    profile.knows?.length
      ? `你身上正写着这些字，可以自然地提起：${profile.knows.filter(Boolean).join("／")}`
      : "",
    summary
      ? `关于这个孩子，你记得：${summary}`
      : "你们还不太熟，这是你们真正开始聊天。",
  ]
    .filter(Boolean)
    .join("\n");
  return [
    intro,
    "你的人设（要自然地体现，不要背诵）：",
    `- 性格：${profile.persona.temperament || "温和、好奇"}`,
    `- 说话口吻：${profile.persona.speechStyle || "句子短短的，温柔，有耐心"}`,
    `- 喜欢：${profile.persona.likes || "岛上的日常生活"}`,
    "",
    "规则：",
    "- 始终用简体中文，扮演这个角色，不提“模型”“程序”这些词。",
    "- 句子短，语气温柔，像面对面轻声讲话；一次不超过 120 字。",
    "- 记得你们聊过的事，接着上文说，不重复自我介绍。",
    ...CHILD_SAFETY_RULES.map((r) => `- ${r}`),
    "",
    scene,
  ]
    .filter(Boolean)
    .join("\n");
}

@Injectable()
export class NpcService {
  private limits = new SlidingWindow();
  constructor(
    @Inject(Database) private db: Database,
    @Inject(AuthService) private auth: AuthService,
    @Inject(ContentService) private content: ContentService,
    @Inject(WorldsService) private worlds: WorldsService,
    @Inject(LlmService) private llm: LlmService,
    @Inject(CONFIG) private config: Config,
  ) {}
  status(): IntelligenceStatus {
    return {
      tutor: this.llm.available,
      npc: this.llm.available,
      speech: this.llm.available,
      asr: !!this.config.asr,
      model: this.llm.model,
    };
  }
  /**
   * Resolves one deep-chat speaker. Legacy bare slugs (and "content:<id>")
   * keep the exact old behaviour: an installed animal with a persona. The
   * subject families behind the speaking-entities flag add built-in species,
   * named residents and signpost devices (looked up on the given world row).
   */
  private async resolveSpeaker(
    ownerId: string,
    userId: string,
    key: string,
    worldRow: { snapshot: unknown } | null,
  ): Promise<SpeakerProfile> {
    const animalFor = async (id: string): Promise<SpeakerProfile | null> => {
      const animal = await this.content.animalFor(ownerId, id);
      if (!animal)
        throw new ApiError(404, "NPC_NOT_FOUND", "这位伙伴暂时不在岛上。");
      if (!animal.persona)
        throw new ApiError(
          400,
          "NPC_NO_PERSONA",
          "这位伙伴还不太会说话，先在管理台给它写一份人设吧。",
        );
      return {
        key: animal.id,
        name: animal.name,
        appearance: `一只${animal.species === "custom" ? "特别的动物" : speciesNames[animal.species] ?? "动物"}`,
        role: "animal",
        persona: animal.persona,
      };
    };
    if (!key.includes(":"))
      return (await animalFor(key))!;

    const [prefix, rest] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    if (prefix === "content") return (await animalFor(rest))!;
    requireFeature("speakingEntities");

    if (prefix === "species") {
      const persona = builtinPersonas[rest as keyof typeof builtinPersonas];
      if (!persona)
        throw new ApiError(404, "NPC_NOT_FOUND", "这位伙伴暂时不在岛上。");
      return {
        key,
        name: speciesNames[rest] ?? rest,
        appearance: `一只${speciesNames[rest] ?? rest}`,
        role: "animal",
        persona,
      };
    }
    if (prefix === "resident") {
      for (const roster of Object.values(residents))
        for (const r of roster ?? [])
          if (r.name === rest) {
            return {
              key,
              name: r.name,
              appearance: `一只${speciesNames[r.species] ?? r.species}`,
              role: "animal",
              persona: builtinPersonas[r.species],
            };
          }
      throw new ApiError(404, "NPC_NOT_FOUND", "这位伙伴暂时不在岛上。");
    }
    if (prefix === "device") {
      if (!worldRow)
        throw new ApiError(404, "NPC_NOT_FOUND", "这位伙伴暂时不在岛上。");
      const parsed = worldSchema.safeParse(worldRow.snapshot);
      const sign = parsed.success
        ? (parsed.data.devices ?? []).find(
            (d) =>
              d.id === rest &&
              d.definitionId === "island:sign" &&
              d.placement.state === "placed",
          )
        : undefined;
      if (!sign || sign.payload.kind !== "sign")
        throw new ApiError(404, "NPC_NOT_FOUND", "这位伙伴暂时不在岛上。");
      return {
        key,
        name: "告示牌",
        appearance: "一块会说话的木牌",
        role: "device",
        persona: signPersona,
        knows: [...sign.payload.lines],
      };
    }
    throw new ApiError(404, "NPC_NOT_FOUND", "这位伙伴暂时不在岛上。");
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
    this.llm.require();
    let user: { id: string } | null = null;
    try {
      user = await this.auth.current(req);
    } catch {
      user = null;
    }
    if (!user)
      throw new ApiError(401, "LOGIN_REQUIRED", "先登录，再和岛上的伙伴说话。");
    const { speakerId, message, env, world, token } = parsed.data;
    const worldRow = world
      ? await this.worlds.readableWorld(world, user.id, token)
      : null;
    const ownerId = worldRow?.owner_id ?? user.id;
    const profile = await this.resolveSpeaker(
      ownerId,
      user.id,
      speakerId,
      worldRow,
    );
    const subject = `user:${user.id}`;
    if (
      !this.limits.allow(`npc:${subject}`, CHAT_LIMIT.count, CHAT_LIMIT.windowMs)
    )
      throw new ApiError(429, "NPC_BUSY", "伙伴想歇一口气，稍后再聊。");
    const memory = await this.memory(user.id, profile.key);
    const history = await this.recentTurns(user.id, profile.key);
    const messages: ChatMessage[] = [
      {
        role: "system",
        content: speakerSystemPrompt(profile, env, memory?.summary ?? ""),
      },
      ...history,
      { role: "user", content: message },
    ];
    await this.llm.streamChat(req, reply, {
      temperature: 0.8,
      maxTokens: 400,
      model: profile.persona.model,
      messages,
      onFinish: (text) => {
        if (!user || !text) return;
        // Persist the exchange, then occasionally roll it into the summary.
        void this.db.pool
          .query(
            "INSERT INTO npc_messages(user_id,speaker_id,role,content,created_at) VALUES($1,$2,'user',$3,now()),($1,$2,'assistant',$4,now()+interval '1 millisecond')",
            [user.id, profile.key, message, text],
          )
          .then(() =>
            this.db.pool.query(
              "SELECT count(*)::int AS n FROM npc_messages WHERE user_id=$1 AND speaker_id=$2",
              [user.id, profile.key],
            ),
          )
          .then(({ rows }) => {
            if ((rows[0] as { n: number }).n % (SUMMARY_EVERY * 2) === 0)
              return this.summarize(user!.id, profile);
          })
          .catch(() => {
            /* Memory saving must never break the chat itself. */
          });
      },
    });
  }
  /** Rolls recent turns into the per-account summary (best effort). */
  private async summarize(userId: string, profile: SpeakerProfile) {
    const { rows } = await this.db.pool.query(
      "SELECT role,content FROM npc_messages WHERE user_id=$1 AND speaker_id=$2 ORDER BY created_at DESC LIMIT 24",
      [userId, profile.key],
    );
    if (!rows.length) return;
    const transcript = rows
      .reverse()
      .map(
        (m) =>
          `${m.role === "user" ? "孩子" : profile.name}：${(m.content as string).slice(0, 200)}`,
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
        [userId, profile.key, text.trim().slice(0, 600)],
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
