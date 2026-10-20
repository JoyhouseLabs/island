import "reflect-metadata";
import {
  Module,
  Controller,
  Get,
  Param,
  Res,
  Inject,
  HttpException,
  type ArgumentsHost,
  type ExceptionFilter,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from "@nestjs/platform-fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import websocket from "@fastify/websocket";
import type { FastifyReply } from "fastify";
import { readFile, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { CONFIG, loadConfig, type Config } from "./config.js";
import { Database } from "./database.js";
import { AuthService, AuthController } from "./auth.js";
import { WorldsService, WorldsController } from "./worlds.js";
import { ContentService, ContentController } from "./content.js";
import { AdminService, AdminController } from "./admin.js";
import { LlmService } from "./llm.js";
import { NpcService, NpcController, IntelligenceController } from "./npc.js";
import { TutorService, TutorController } from "./tutor.js";
import { ReadingService, ReadingController } from "./reading.js";
import { StudioService, StudioController } from "./studio.js";
import { registerPresence, PresenceHub } from "./presence.js";
import { ApiError } from "./errors.js";
import type { AssetManifest } from "@island/contracts";
const assetRoot = fileURLToPath(
  new URL("../../web/public/assets/", import.meta.url),
);
const assetFiles: Record<string, string> = {
  fox: "fox.glb",
  shore: "shore.wav",
  rain: "rain.wav",
  wind: "wind.wav",
  thunder: "thunder.wav",
  "voice-panda": "voice-panda.wav",
  "voice-giraffe": "voice-giraffe.wav",
  "voice-wolf": "voice-wolf.wav",
  "voice-fox": "voice-fox.wav",
  "voice-friend": "voice-friend.wav",
};
@Controller()
class HealthContentController {
  constructor(@Inject(Database) private db: Database) {}
  @Get("health") async health() {
    await this.db.pool.query("SELECT 1");
    return { status: "ok", storage: "postgresql", version: "0.1.0" };
  }
  @Get("content/core") async manifest() {
    try {
      return JSON.parse(
        await readFile(resolve(assetRoot, "manifest.json"), "utf8"),
      );
    } catch {
      throw new ApiError(
        503,
        "ASSETS_NOT_READY",
        "内容包未准备，请运行 pnpm assets:prepare。",
      );
    }
  }
  @Get("content/core/:assetId") async asset(
    @Param("assetId") id: string,
    @Res() reply: FastifyReply,
  ) {
    const manifest = (await this.manifest()) as AssetManifest;
    const a = manifest.assets.find((a) => a.id === id);
    if (!a) throw new ApiError(404, "ASSET_NOT_FOUND", "资源不存在。");
    const filename = assetFiles[id] ?? null;
    if (!filename) throw new ApiError(404, "ASSET_NOT_FOUND", "资源不存在。");
    const path = resolve(assetRoot, filename);
    await stat(path);
    reply
      .header("Cache-Control", "public, max-age=3600")
      .header("ETag", `"${a.sha256}"`)
      .type(a.mime);
    return reply.send(createReadStream(path));
  }
}
class ErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    if (error instanceof HttpException) {
      const body = error.getResponse();
      reply
        .status(error.getStatus())
        .send(
          typeof body === "object"
            ? body
            : { error: { code: "REQUEST_FAILED", message: body } },
        );
    } else {
      console.error(
        "Internal API error:",
        error instanceof Error ? error.message : "unknown",
      );
      reply
        .status(500)
        .send({
          error: {
            code: "INTERNAL_ERROR",
            message: "服务暂时不可用，你的本地草稿会保留。",
          },
        });
    }
  }
}
export async function createApplication(config: Config = loadConfig()) {
  @Module({
    controllers: [
      AuthController,
      WorldsController,
      HealthContentController,
      TutorController,
      ContentController,
      AdminController,
      NpcController,
      IntelligenceController,
      ReadingController,
      StudioController,
    ],
    providers: [
      { provide: CONFIG, useValue: config },
      PresenceHub,
      Database,
      AuthService,
      WorldsService,
      TutorService,
      ContentService,
      AdminService,
      LlmService,
      NpcService,
      ReadingService,
      StudioService,
    ],
  })
  class AppModule {}
  const adapter = new FastifyAdapter({
    bodyLimit: 2 * 1024 * 1024,
    logger: false,
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    adapter,
    {
      logger: config.production ? ["error", "warn"] : ["error", "warn", "log"],
    },
  );
  await app.register(cookie);
  await app.register(multipart, {
    limits: { fileSize: 50 * 1024 * 1024, files: 1 },
  });
  app.setGlobalPrefix("api");
  app.useGlobalFilters(new ErrorFilter());
  const fastify = app.getHttpAdapter().getInstance();
  fastify.addHook(
    "onRequest",
    async (req: import("fastify").FastifyRequest, reply: FastifyReply) => {
      reply
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer");
      if (req.url.startsWith("/api/auth"))
        reply.header("Cache-Control", "no-store");
      if (
        ["POST", "PUT", "PATCH", "DELETE"].includes(req.method) &&
        req.headers.origin &&
        !config.origins.includes(req.headers.origin)
      )
        return reply
          .status(403)
          .send({
            error: { code: "INVALID_ORIGIN", message: "请求来源校验失败。" },
          });
    },
  );
  await app.init();
  // Realtime presence rides on the raw fastify instance (Nest has no
  // controller there), so it must register after DI is live but before
  // ready(). The websocket plugin decorates the route handling itself.
  await app.register(websocket);
  const rooms = registerPresence(fastify, {
    db: app.get(Database),
    auth: app.get(AuthService),
    config,
  });
  app.get(PresenceHub).bind(rooms);
  await fastify.ready();
  return app;
}
