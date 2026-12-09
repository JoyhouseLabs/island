import { createHash } from "node:crypto";
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Req, Res } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { voiceFamilySchema, voiceSettingsSchema, voiceTargetSchema } from "@island/contracts";
import { AuthService, sessionToken } from "../../auth/auth.js";
import { AdminService } from "../../content/admin.js";
import { ApiError, uuid } from "../../core/errors.js";
import { LlmService, SlidingWindow } from "../../core/llm.js";
import { NpcService } from "../../residents/npc.js";
import { ASR_MAX_BYTES, normalizeAsrMime, TutorService } from "../tutor.js";
import { checkRecording } from "./audio.js";
import { VoiceBilling } from "./billing.js";

const MAX_REPLY_BYTES = 2 * 1024 * 1024;

function validWave(audio: Buffer) {
  if (audio.length < 44 || audio.length > MAX_REPLY_BYTES ||
      audio.toString("ascii", 0, 4) !== "RIFF" || audio.toString("ascii", 8, 12) !== "WAVE")
    return false;
  let format = false;
  for (let offset = 12; offset + 8 <= audio.length;) {
    const id = audio.toString("ascii", offset, offset + 4);
    const size = audio.readUInt32LE(offset + 4);
    if (offset + 8 + size > audio.length) return false;
    if (id === "fmt ") format = size >= 16;
    if (id === "data") return format && size > 0;
    offset += 8 + size + (size % 2);
  }
  return false;
}

@Controller("voice-chat")
export class VoiceChatController {
  private readonly attempts = new SlidingWindow();

  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(VoiceBilling) private readonly billing: VoiceBilling,
    @Inject(TutorService) private readonly tutor: TutorService,
    @Inject(NpcService) private readonly npc: NpcService,
    @Inject(LlmService) private readonly llm: LlmService,
  ) {}

  private async user(req: FastifyRequest) {
    const user = await this.auth.current(req);
    if (user.provider === "guest")
      throw new ApiError(403, "VOICE_LOGIN_REQUIRED", "请先登录正式账号，再使用语音聊天。");
    return user;
  }

  private available() {
    const status = this.tutor.status();
    return status.chat && status.asr && status.speech;
  }

  @Get("quote") async quote(@Req() req: FastifyRequest) {
    return this.billing.quote((await this.user(req)).id, this.available());
  }

  @Put("family") async family(@Req() req: FastifyRequest, @Body() body: unknown) {
    const user = await this.user(req);
    const parsed = voiceFamilySchema.safeParse(body);
    if (!parsed.success) throw new ApiError(400, "VOICE_FAMILY_INVALID", "请选择有效的家庭额度。");
    await this.billing.updateFamily(user.id, sessionToken(req)!, parsed.data);
    return this.billing.quote(user.id, this.available());
  }

  @Post("turns/:id")
  @HttpCode(200)
  async turn(@Req() req: FastifyRequest, @Param("id") rawId: string) {
    const user = await this.user(req);
    const id = uuid(rawId);
    if (!this.attempts.allow(user.id, 20, 60_000) || !this.attempts.allow("ip:" + req.ip, 60, 60_000))
      throw new ApiError(429, "VOICE_RATE_LIMIT", "语音请求太频繁，稍后再试。");
    if (!req.isMultipart()) throw new ApiError(400, "VOICE_RECORDING_REQUIRED", "请先录一段语音。");
    const file = await req.file({ limits: { files: 1, fields: 3, parts: 4, fileSize: ASR_MAX_BYTES, fieldSize: 30_000 } });
    if (!file || file.fieldname !== "recording")
      throw new ApiError(400, "VOICE_RECORDING_REQUIRED", "请先录一段语音。");
    const mime = normalizeAsrMime(file.mimetype);
    if (mime !== "audio/webm" && mime !== "audio/mp4")
      throw new ApiError(415, "UNSUPPORTED_AUDIO", "请选择浏览器录制的语音。");
    const field = (name: string) => {
      const part = file.fields[name];
      return part && !Array.isArray(part) && part.type === "field" ? part.value : undefined;
    };
    if (field("accountId") !== user.id)
      throw new ApiError(409, "VOICE_ACCOUNT_CHANGED", "登录账号已变化，请重新打开语音聊天。");
    const version = Number(field("version"));
    let target: unknown;
    try {
      target = JSON.parse(String(field("target")));
    } catch {
      throw new ApiError(400, "VOICE_TARGET_INVALID", "请重新打开对话再试。");
    }
    const parsed = voiceTargetSchema.safeParse(target);
    if (!parsed.success || !Number.isSafeInteger(version) || version < 1)
      throw new ApiError(400, "VOICE_TARGET_INVALID", "请重新打开对话再试。");
    let recording: Buffer;
    try {
      recording = await file.toBuffer();
    } catch (error) {
      if ((error as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE")
        throw new ApiError(413, "AUDIO_TOO_LONG", "这段声音有点长，请说短一点。");
      throw error;
    }
    if (!recording.length) throw new ApiError(400, "VOICE_RECORDING_REQUIRED", "没有收到声音，请重新录音。");
    const fingerprint = createHash("sha256").update(JSON.stringify([parsed.data, mime])).update(recording).digest("hex");
    const reservation = await this.billing.reserve(user.id, id, parsed.data.kind, fingerprint, version, this.available());
    if (reservation.prior) return reservation.prior;

    let options;
    let transcript: string;
    let reply: string;
    try {
      const target = parsed.data;
      const prepare = target.kind === "npc"
        ? await this.npc.prepareChat(user, target, reservation.receipt)
        : await this.tutor.prepareChat(user.id, target);
      await checkRecording(recording, mime);
      const validated = await this.billing.get(user.id, id);
      if (validated.state !== "processing") return validated;
      transcript = (await this.tutor.recognize(recording, mime)).trim().slice(0, 400);
      if (!/[\p{L}\p{N}]/u.test(transcript))
        throw new ApiError(422, "VOICE_NOT_UNDERSTOOD", "没有听清，请再说一次。");
      const recognized = await this.billing.get(user.id, id);
      if (recognized.state !== "processing") return recognized;
      options = await prepare(transcript);
      reply = (await this.llm.completion(options)).trim().slice(0, 300);
      if (!reply) throw new ApiError(502, "VOICE_EMPTY_REPLY", "这一轮没有收到回复。");
    } catch (error) {
      const detail = error instanceof ApiError ? error.getResponse() as { error: { message: string } } : null;
      return (await this.billing.finish(user.id, id, {
        state: "failed",
        message: (detail?.error.message ?? "语音暂时没能完成。") + " 本轮未扣费。",
      })).turn;
    }

    const answered = await this.billing.get(user.id, id);
    if (answered.state !== "processing") return answered;
    const audio = await this.tutor.synthesize(reply).catch(() => null);
    const output = audio && validWave(audio)
      ? { state: "charged" as const, transcript, reply, audio }
      : { state: "text" as const, transcript, reply, message: "语音回复暂时无法播放，本轮未扣费。" };
    const settled = await this.billing.finish(user.id, id, output);
    if (settled.won) options.onFinish?.(reply, "stop");
    return settled.turn;
  }

  @Get("turns/:id") async status(@Req() req: FastifyRequest, @Param("id") id: string) {
    return this.billing.get((await this.user(req)).id, uuid(id));
  }

  @Delete("turns/:id") async cancel(@Req() req: FastifyRequest, @Param("id") id: string) {
    const user = await this.user(req);
    return (await this.billing.finish(user.id, uuid(id), {
      state: "cancelled", message: "已取消，本轮未扣费。",
    })).turn;
  }

  @Get("turns/:id/audio") async audio(@Req() req: FastifyRequest, @Param("id") id: string, @Res() res: FastifyReply) {
    const bytes = await this.billing.audio((await this.user(req)).id, uuid(id));
    return res.type("audio/wav").send(bytes);
  }
}

@Controller("admin/voice-chat")
export class VoiceAdminController {
  constructor(
    @Inject(AdminService) private readonly admin: AdminService,
    @Inject(VoiceBilling) private readonly billing: VoiceBilling,
  ) {}

  @Get() async read(@Req() req: FastifyRequest) {
    await this.admin.requireAdmin(req);
    return this.billing.adminSettings();
  }

  @Put() async update(@Req() req: FastifyRequest, @Body() body: unknown) {
    const user = await this.admin.requireAdmin(req);
    const parsed = voiceSettingsSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "VOICE_SETTINGS_INVALID", "价格和每日额度须为正整数，每日额度至少够一轮。");
    return this.billing.updateSettings(user.id, parsed.data);
  }
}
