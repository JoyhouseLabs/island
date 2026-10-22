import {
  Body,
  Controller,
  Get,
  Inject,
  Injectable,
  Param,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import {
  studioStartSchema,
  studioVoiceoverSchema,
  type StudioStartRequest,
  type StudioStatus,
  type StudioTask,
  type StudioVoiceover,
} from "@island/contracts";
import { CONFIG, type Config } from "./config.js";
import { AuthService } from "./auth.js";
import { ApiError } from "./errors.js";
import { LlmService, SlidingWindow } from "./llm.js";

const START_LIMIT = { count: 4, windowMs: 60_000 };
const POLL_LIMIT = { count: 60, windowMs: 60_000 };
const VOICEOVER_LIMIT = { count: 4, windowMs: 60_000 };
const TASK_ID = /^[A-Za-z0-9._:-]{1,256}$/;
const VOICEOVER_ID = /^[0-9a-f]{16}$/;
/** Narrated clips are local leftovers, not content: keep them an hour or two. */
const VOICEOVER_TTL_MS = 2 * 60 * 60_000;
const MAX_CLIP_BYTES = 32 * 1024 * 1024;
/** Uploaded asset files live in <repo>/data; temp mux output goes next door. */
const VOICEOVER_DIR = new URL(
  "../../../data/tmp/studio-vo/",
  import.meta.url,
);
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";
const run = promisify(execFile);

/** One aiai generation credential block. */
type Aiai = NonNullable<Config["aiai"]>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
function safeOutputUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 4_096)
    return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * The AI 工坊: text-to-image, image-to-image (reference) and text-to-video
 * through the aiai-v1 gateway (the same protocol the LifeOS desktop app
 * speaks). Tasks are asynchronous — clients poll — and the server keeps no
 * job state: the gateway is the source of truth.
 */
@Injectable()
export class StudioService {
  private readonly limits = new SlidingWindow();
  /** id → narrated clip on disk, dropped (and unlinked) after the TTL. */
  private readonly voiceovers = new Map<
    string,
    { path: string; timer: NodeJS.Timeout }
  >();
  private ffmpegReady: boolean | null = null;

  constructor(
    @Inject(AuthService) private auth: AuthService,
    @Inject(CONFIG) private config: Config,
    @Inject(LlmService) private llm: LlmService,
  ) {
    // Fire-and-forget: status() stays synchronous and reads this cache.
    void this.probeFfmpeg();
  }

  private async probeFfmpeg(): Promise<boolean> {
    if (this.ffmpegReady !== null) return this.ffmpegReady;
    try {
      await run(FFMPEG, ["-version"], { timeout: 10_000 });
      await run(FFPROBE, ["-version"], { timeout: 10_000 });
      this.ffmpegReady = true;
    } catch {
      this.ffmpegReady = false;
    }
    return this.ffmpegReady;
  }

  status(): StudioStatus {
    const aiai = this.config.aiai;
    return {
      configured: !!aiai,
      imageModel: aiai?.imageModel ?? "",
      videoModel: aiai?.videoModel ?? "",
      voiceover: !!this.config.llm && this.ffmpegReady === true,
    };
  }

  private require(): Aiai {
    if (!this.config.aiai)
      throw new ApiError(
        503,
        "STUDIO_NOT_CONFIGURED",
        "工坊还没开炉。（服务端未配置 AIAI_API_KEY）",
      );
    return this.config.aiai;
  }

  private async call(
    aiai: Aiai,
    path: string,
    init: RequestInit,
    timeoutMs = 60_000,
  ): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await fetch(`${aiai.baseUrl}${path}`, {
        ...init,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${aiai.apiKey}`,
          "content-type": "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new ApiError(502, "STUDIO_UPSTREAM", "工坊的炉子没反应，稍后再试。");
    }
    const body = await response.json().catch(() => null);
    if (!isRecord(body))
      throw new ApiError(
        502,
        "STUDIO_UPSTREAM",
        `工坊返回了看不懂的东西（HTTP ${response.status}）。`,
      );
    if (!response.ok) {
      const message =
        (typeof body.error === "string" && body.error) ||
        (isRecord(body.error) && typeof body.error.message === "string"
          ? body.error.message
          : "") ||
        (typeof body.error_message === "string" && body.error_message) ||
        `HTTP ${response.status}`;
      throw new ApiError(502, "STUDIO_UPSTREAM", message.slice(0, 300));
    }
    return body;
  }

  /** Submits a generation task; the gateway returns a task id. */
  async start(req: FastifyRequest, body: unknown): Promise<StudioTask> {
    const user = await this.auth.current(req);
    const parsed = studioStartSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_STUDIO_REQUEST", "这个想法工坊没能理解。");
    const aiai = this.require();
    if (!this.limits.allow(`start:${user.id}`, START_LIMIT.count, START_LIMIT.windowMs))
      throw new ApiError(429, "STUDIO_BUSY", "工坊正在赶工，喝口水再来。");
    const p = parsed.data;
    const json = await this.call(aiai, p.kind === "image" ? "/images/generations" : "/videos/generations", {
      method: "POST",
      body: JSON.stringify(this.startBody(p)),
    });
    const task = this.normalize(json, p.kind);
    if (!TASK_ID.test(task.taskId)) throw new ApiError(502, "STUDIO_UPSTREAM", "工坊没有返回可追踪的任务编号。");
    await this.auth.db.pool.query("INSERT INTO studio_tasks(task_id,user_id,kind,prompt,result) VALUES($1,$2,$3,$4,$5)", [task.taskId,user.id,p.kind,p.prompt,JSON.stringify(task)]);
    return task;
  }

  async tasks(req: FastifyRequest) {
    const user = await this.auth.current(req);
    const {rows} = await this.auth.db.pool.query("SELECT kind,prompt,result,created_at FROM studio_tasks WHERE user_id=$1 ORDER BY created_at DESC LIMIT 24",[user.id]);
    return { tasks: rows.map(r => ({ kind:r.kind, prompt:r.prompt, task:r.result, createdAt:new Date(r.created_at).toISOString() })) };
  }

  /** Request body mirroring the aiai-v1 gateway schema. */
  private startBody(p: StudioStartRequest): Record<string, unknown> {
    const aiai = this.require();
    const model = p.kind === "image" ? aiai.imageModel : aiai.videoModel;
    return {
      async: true,
      model,
      prompt: p.prompt,
      ...(p.aspectRatio ? { aspect_ratio: p.aspectRatio } : {}),
      ...(p.kind === "video" && p.durationSeconds
        ? { duration: p.durationSeconds }
        : {}),
      ...(p.referenceUrl ? { image: p.referenceUrl } : {}),
      ...(p.kind === "image"
        ? { n: 1, response_format: "url" }
        : p.resolution
          ? { quality: p.resolution === "1080p" ? "pro" : "std" }
          : {}),
    };
  }

  /** Polls one task. Image and video live on different endpoints. */
  async poll(
    req: FastifyRequest,
    kind: "image" | "video",
    taskId: string,
  ): Promise<StudioTask> {
    const user = await this.auth.current(req);
    if (!TASK_ID.test(taskId))
      throw new ApiError(400, "INVALID_STUDIO_TASK", "任务编号无效。");
    const owned = await this.auth.db.pool.query("SELECT result FROM studio_tasks WHERE task_id=$1 AND user_id=$2 AND kind=$3",[taskId,user.id,kind]);
    if (!owned.rowCount) throw new ApiError(404, "STUDIO_TASK_NOT_FOUND", "找不到自己的生成任务。");
    const cached = owned.rows[0].result as StudioTask;
    if (cached.status === "succeeded" || cached.status === "failed") return cached;
    const aiai = this.require();
    if (
      !this.limits.allow(
        `poll:${taskId}`,
        POLL_LIMIT.count,
        POLL_LIMIT.windowMs,
      )
    )
      throw new ApiError(429, "STUDIO_BUSY", "查得太急啦，缓缓。");
    const path =
      kind === "image" ? `/images/${taskId}` : `/video/${taskId}/result`;
    // Polls must answer before the web client's 30s poll timeout does.
    const json = await this.call(aiai, path, { method: "GET" }, 25_000);
    const result = { ...this.normalize(json, kind), taskId };
    const updated = await this.auth.db.pool.query("UPDATE studio_tasks SET result=$2,updated_at=now() WHERE task_id=$1 AND kind=$3 AND user_id=$4 AND result->>'status' NOT IN ('succeeded','failed') RETURNING result",[taskId,JSON.stringify(result),kind,user.id]);
    return updated.rows[0]?.result ?? (await this.auth.db.pool.query("SELECT result FROM studio_tasks WHERE task_id=$1 AND kind=$2 AND user_id=$3",[taskId,kind,user.id])).rows[0].result;
  }

  /** The gateway's clips ship silent; this narrates one. The prompt becomes
   *  a single gentle sentence (LLM), TTS speaks it, ffmpeg pads/trims it to
   *  the clip's length and muxes it on as an AAC track. */
  async voiceover(req: FastifyRequest, body: unknown): Promise<StudioVoiceover> {
    const user = await this.auth.current(req);
    const parsed = studioVoiceoverSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_STUDIO_REQUEST", "这个想法工坊没能理解。");
    const llm = this.config.llm;
    if (!llm)
      throw new ApiError(
        503,
        "STUDIO_NOT_CONFIGURED",
        "配音需要语音服务。（服务端未配置 LLM_API_KEY）",
      );
    if (!(await this.probeFfmpeg()))
      throw new ApiError(
        503,
        "STUDIO_NOT_CONFIGURED",
        "这台机器上没有找到 ffmpeg，暂时没法配音。",
      );
    if (
      !this.limits.allow(
        `vo:${user.id}`,
        VOICEOVER_LIMIT.count,
        VOICEOVER_LIMIT.windowMs,
      )
    )
      throw new ApiError(429, "STUDIO_BUSY", "工坊正在赶工，喝口水再来。");
    const p = parsed.data;
    const narration =
      p.narration ?? (await this.rewriteNarration(p.prompt));
    const [audio, clip] = await Promise.all([
      this.synthesize(narration),
      this.download(p.videoUrl),
    ]);
    const id = randomBytes(8).toString("hex");
    const path = await this.mux(id, clip, audio);
    const timer = setTimeout(() => {
      void rm(path, { force: true });
      this.voiceovers.delete(id);
    }, VOICEOVER_TTL_MS).unref();
    this.voiceovers.set(id, { path, timer });
    return { videoUrl: `/api/studio/voiceover/${id}`, narration };
  }

  /** Streams one narrated clip back; caller checked the id shape. */
  voiced(reply: FastifyReply, id: string): void {
    const entry = VOICEOVER_ID.test(id) ? this.voiceovers.get(id) : undefined;
    if (!entry)
      throw new ApiError(404, "STUDIO_NOT_FOUND", "这段配音已经收起来了，重新配一次吧。");
    void stat(entry.path).then(
      (s) => {
        reply
          .header("Cache-Control", "no-store")
          .header("Content-Length", String(s.size))
          .type("video/mp4");
        reply.send(createReadStream(entry.path));
      },
      () => {
        this.voiceovers.delete(id);
        void reply.status(404).send({
          error: { code: "STUDIO_NOT_FOUND", message: "这段配音已经收起来了。" },
        });
      },
    );
  }

  /** One gentle spoken line from a picture description; falls back to the
   *  prompt itself when the model is having a moment. */
  private async rewriteNarration(prompt: string): Promise<string> {
    try {
      const text = (
        await this.llm.completion({
          temperature: 0.7,
          maxTokens: 90,
          messages: [
            {
              role: "system",
              content:
                "你给儿童治愈系小岛的短视频写旁白。把画面描述改写成一句温柔、口语、适合朗读的旁白，40 字以内。只输出旁白本身，不要引号、不要解释。",
            },
            { role: "user", content: prompt },
          ],
        })
      )
        .split("\n")[0]
        ?.trim()
        .replace(/^["“”']+|["“”']+$/g, "")
        .slice(0, 300);
      if (text) return text;
    } catch {
      /* narration falls back to the raw prompt */
    }
    return prompt.slice(0, 300);
  }

  /** Same TTS call shape as reading.speak: MiniMax speech-* models reject
   *  response_format and answer mp3; OpenAI-shaped models honor wav. */
  private async synthesize(text: string): Promise<Buffer> {
    const llm = this.config.llm;
    if (!llm) throw new ApiError(503, "STUDIO_NOT_CONFIGURED", "还没有语音服务。");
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
          ...(llm.ttsModel.startsWith("speech-")
            ? {}
            : { response_format: "wav" }),
          ...(llm.ttsVoice ? { voice: llm.ttsVoice } : {}),
        }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!upstream.ok) throw new Error("tts status");
      // The abort signal covers the body download too: reading it outside
      // the try would let an AbortError escape as INTERNAL_ERROR.
      const bytes = Buffer.from(await upstream.arrayBuffer());
      if (!bytes.length) throw new Error("tts empty");
      return bytes;
    } catch {
      throw new ApiError(502, "TTS_UPSTREAM", "旁白的声音一时没有出来。");
    }
  }

  private async download(url: string): Promise<Buffer> {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error("clip status");
      const declared = Number(response.headers.get("content-length") ?? 0);
      if (declared > MAX_CLIP_BYTES)
        throw new ApiError(502, "STUDIO_UPSTREAM", "这段视频太大，配不了音。");
      // Same try-wrapping as synthesize: body reads can still time out.
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_CLIP_BYTES)
        throw new Error("clip bytes");
      return bytes;
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError(502, "STUDIO_UPSTREAM", "视频一时取不回来，稍后再试。");
    }
  }

  /** Pads/trims the narration to the clip's duration and muxes it on. */
  private async mux(
    id: string,
    clip: Buffer,
    audio: Buffer,
  ): Promise<string> {
    await mkdir(VOICEOVER_DIR, { recursive: true });
    const work = new URL(`${id}/`, VOICEOVER_DIR);
    await mkdir(work, { recursive: true });
    const inPath = new URL("in.mp4", work).pathname;
    const audioPath = new URL("audio", work).pathname;
    // The finished clip must not live inside `work` — the finally below
    // sweeps the working directory away.
    const outPath = new URL(`${id}.mp4`, VOICEOVER_DIR).pathname;
    await Promise.all([writeFile(inPath, clip), writeFile(audioPath, audio)]);
    try {
      const seconds = await this.durationOf(inPath);
      // whole_dur pads a short narration with silence up to the clip's
      // length, atrim cuts a long one; the video stream itself is untouched.
      const filter = `[1:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,apad=whole_dur=${seconds.toFixed(3)},atrim=duration=${seconds.toFixed(3)},asetpts=N/SR/TB[a]`;
      const args = (videoCodec: string[]) => [
        "-y",
        "-i",
        inPath,
        "-i",
        audioPath,
        "-filter_complex",
        filter,
        "-map",
        "0:v",
        "-map",
        "[a]",
        ...videoCodec,
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        outPath,
      ];
      try {
        await run(FFMPEG, args(["-c:v", "copy"]), { timeout: 120_000 });
      } catch {
        // Stream copy can fail on exotic pixel formats; re-encode instead.
        await run(
          FFMPEG,
          args(["-c:v", "libx264", "-preset", "veryfast"]),
          { timeout: 180_000 },
        );
      }
      return outPath;
    } catch {
      throw new ApiError(502, "STUDIO_UPSTREAM", "音轨没能合上去，稍后再试。");
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Clip length in seconds via ffprobe (format.duration). */
  private async durationOf(path: string): Promise<number> {
    const { stdout } = await run(
      FFPROBE,
      ["-v", "error", "-show_entries", "format=duration", "-of", "json", path],
      { timeout: 30_000 },
    );
    const parsed = JSON.parse(stdout) as { format?: { duration?: unknown } };
    const seconds = Number(parsed.format?.duration);
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 600)
      throw new Error("unexpected duration");
    return seconds;
  }

  /** Maps gateway statuses onto the shared StudioTask shape. */
  private normalize(
    json: Record<string, unknown>,
    kind: "image" | "video",
  ): StudioTask {
    const id =
      (typeof json.task_id === "string" && json.task_id) ||
      (typeof json.id === "string" && json.id) ||
      "";
    const status = (
      (typeof json.status === "string" && json.status) ||
      (typeof json.task_status === "string" && json.task_status) ||
      ""
    ).toLowerCase();
    const outputs: string[] = [];
    const arrays = [json.data, json.output, json.result, json.video_result];
    for (const array of arrays) {
      if (!Array.isArray(array)) continue;
      for (const item of array) {
        const url =
          (isRecord(item) && safeOutputUrl(item.url)) ||
          (typeof item === "string" && safeOutputUrl(item));
        if (url) outputs.push(url);
      }
    }
    const direct = safeOutputUrl(
      kind === "video" ? json.video_url : json.image_url,
    );
    if (direct) outputs.push(direct);
    const error =
      (typeof json.error_message === "string" && json.error_message) ||
      (isRecord(json.error) && typeof json.error.message === "string"
        ? json.error.message
        : "") ||
      (typeof json.error === "string" ? json.error : "") ||
      null;
    let normalized: StudioTask["status"];
    if (outputs.length > 0) normalized = "succeeded";
    // The gateway can report completion before the CDN URL lands in the
    // payload; keep waiting instead of calling it a failure.
    else if (["completed", "succeed", "succeeded"].includes(status))
      normalized = "running";
    else if (["failed", "cancelled", "canceled"].includes(status) || error)
      normalized = "failed";
    else if (["pending", "processing", "queued"].includes(status))
      normalized = "pending";
    else if (["running", "in_progress"].includes(status)) normalized = "running";
    else if (id) normalized = "pending";
    else
      throw new ApiError(
        502,
        "STUDIO_UPSTREAM",
        "工坊返回了无法识别的任务状态。",
      );
    return {
      taskId: id,
      status: normalized,
      outputs,
      error: normalized === "failed" ? (error ?? "这次没有生成出结果。") : null,
    };
  }
}

@Controller("studio")
export class StudioController {
  constructor(@Inject(StudioService) private studio: StudioService) {}

  @Get("status")
  status(): StudioStatus {
    return this.studio.status();
  }
  @Get("tasks")
  async tasks(@Req() req: FastifyRequest) { return this.studio.tasks(req); }

  @Post("tasks")
  async start(@Req() req: FastifyRequest, @Body() body: unknown) {
    return this.studio.start(req, body);
  }
  @Get("tasks/:kind/:taskId")
  async poll(
    @Req() req: FastifyRequest,
    @Param("kind") kind: string,
    @Param("taskId") taskId: string,
  ) {
    if (kind !== "image" && kind !== "video")
      throw new ApiError(404, "STUDIO_NOT_FOUND", "没有这种任务。");
    return this.studio.poll(req, kind, taskId);
  }
  @Post("voiceover")
  async voiceover(@Req() req: FastifyRequest, @Body() body: unknown) {
    return this.studio.voiceover(req, body);
  }
  @Get("voiceover/:id")
  voiced(@Res() reply: FastifyReply, @Param("id") id: string) {
    this.studio.voiced(reply, id);
  }
}
