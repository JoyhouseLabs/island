import { PackAdminController, PackController } from "./content/packs/controller.js";
import { PackService } from "./content/packs/service.js";
import { AdultPracticeController } from "./content/adult-practice.js";
import { StoriesController, StoriesService } from "./studio/stories.js";
import { BackpackController, BackpackService } from "./content/backpack.js";
import { StarlightController, StarlightService } from "./residents/starlight-play.js";
import { BirdController, BirdService } from "./residents/bird-play.js";
import { AgentRuntime } from "./residents/agents/runtime.js";
import { CollaborationController, CollaborationService } from "./residents/agents/collaboration.js";
import { registerRunnerSocket } from "./residents/agents/runner-socket.js";
import { ResidentChainController, ResidentChainService } from "./residents/agents/chain-status.js";
import { AgentAdminController } from "./residents/agents/admin.js";
import { CreationsService, CreationsController } from "./studio/creations.js";
import { TrainingController, TrainingService } from "./learning/training.js";
import { CreditsService, CreditsController, AdminCreditsController } from "./payments/credits.js";
import { WechatPay } from "./payments/wechat-pay.js";
import { ShopService, ShopController } from "./payments/shop.js";
import { SocietyService, SocietyController, SocietyAdminController } from "./residents/society.js";
import { StudyService } from "./learning/study/service.js";
import { StudyController } from "./learning/study/controller.js";
import { StudyAdminController, StudyAdminService } from "./learning/study/admin.js";
import { StudyGenerateController, StudyGenerateService } from "./learning/study/generate.js";
import "reflect-metadata";
import { ExplorationController, ExplorationService } from "./worlds/exploration.js";
import { LearningController, LearningService } from "./learning/learning.js";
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
import type { FastifyReply, FastifyRequest } from "fastify";
import { readFile, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { CONFIG, loadConfig, type Config } from "./core/config.js";
import { Database } from "./core/database.js";
import { AuthService, AuthController } from "./auth/auth.js";
import { EmailAuthController, EmailAuthService } from "./auth/email-auth.js";
import { JoyhouseAuthController } from "./auth/joyhouse-auth.js";
import { SceneContentService, SceneContentController } from "./worlds/scene-content.js";
import { CapabilitiesController } from "./worlds/building.js";
import { WorldsService, WorldsController } from "./worlds/worlds.js";
import { ContentService, ContentController } from "./content/content.js";
import { AdminService, AdminController } from "./content/admin.js";
import { LlmService } from "./core/llm.js";
import { NpcService, NpcController, IntelligenceController } from "./residents/npc.js";
import { VoiceBilling } from "./learning/voice/billing.js";
import { VoiceChatController, VoiceAdminController } from "./learning/voice/controller.js";
import { TutorService, TutorController } from "./learning/tutor.js";
import { GuidedVoice } from "./reading/guided-voice.js";
import { IslandVoice } from "./reading/island-voice.js";
import { IslandViewController } from "./reading/island-view.js";
import { GuidedReadingController } from "./reading/guided.js";
import { ReadingService, ReadingController } from "./reading/reading.js";
import { StudioService, StudioController } from "./studio/studio.js";
import { InventoryService, InventoryController } from "./content/inventory.js";
import { registerPresence, PresenceHub } from "./core/presence.js";
import { ApiError } from "./core/errors.js";
import type { AssetManifest } from "@island/contracts";
import { coreAssetsDir } from "./core/paths.js";
@Controller()
class HealthContentController {
  constructor(@Inject(Database) private db: Database) {}
  @Get("health") async health() {
    // Non-sensitive version identity for the release checklist: uptime,
    // database latency and the applied-migration count together answer
    // "which schema is this instance running" without leaking config.
    const startedAt = Date.now();
    await this.db.pool.query("SELECT 1");
    const migrations = await this.db.pool
      .query("SELECT count(*)::int AS n FROM schema_migrations")
      .then(({ rows }) => rows[0]?.n ?? 0)
      .catch(() => null);
    return {
      status: "ok",
      storage: "postgresql",
      version: "0.1.0",
      uptimeSeconds: Math.round(process.uptime()),
      dbLatencyMs: Date.now() - startedAt,
      migrations,
    };
  }
  @Get("content/core") async manifest() {
    try {
      return JSON.parse(
        await readFile(resolve(coreAssetsDir, "manifest.json"), "utf8"),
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
    if (!a || !/^[\w.-]+$/.test(a.file))
      throw new ApiError(404, "ASSET_NOT_FOUND", "资源不存在。");
    const path = resolve(coreAssetsDir, a.file);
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
      CapabilitiesController, SceneContentController,
      AuthController,
      EmailAuthController,
      LearningController, PackController, PackAdminController,
      TrainingController,
      JoyhouseAuthController,
      WorldsController,
      ExplorationController,
      HealthContentController,
      ResidentChainController,
      CollaborationController,
      TutorController, VoiceChatController, VoiceAdminController,
      ContentController, AdultPracticeController,
      AdminController, AgentAdminController,
      NpcController,
      IntelligenceController,
      ReadingController, GuidedReadingController, IslandViewController,
      StudioController, StoriesController,
      SocietyController, SocietyAdminController,
      StudyController, StudyAdminController, StudyGenerateController,
      InventoryController, BackpackController,
      StarlightController,
      BirdController,
      CreationsController,
      ShopController, CreditsController, AdminCreditsController,
    ],
    providers: [
      PackService,
      SceneContentService,
      { provide: CONFIG, useValue: config },
      PresenceHub,
      Database,
      ResidentChainService,
      CollaborationService,
      AuthService,
      EmailAuthService,
      LearningService,
      TrainingService,
      WorldsService,
      ExplorationService,
      TutorService, VoiceBilling,
      ContentService,
      AdminService,
      LlmService, AgentRuntime,
      NpcService,
      ReadingService, GuidedVoice, IslandVoice,
      StudioService, StoriesService,
      SocietyService,
      StudyService, StudyAdminService, StudyGenerateService,
      InventoryService, BackpackService,
      StarlightService,
      BirdService,
      CreationsService,
      ShopService, CreditsService, WechatPay,
    ],
  })
  class AppModule {}
  const adapter = new FastifyAdapter({
    bodyLimit: 2 * 1024 * 1024,
    logger: false,
    // Production is bound to loopback behind Nginx; never trust arbitrary peers.
    trustProxy: config.production ? ["127.0.0.1", "::1"] : false,
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    adapter,
    {
      rawBody: true,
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
  fastify.addContentTypeParser(["text/xml", "application/xml"], { parseAs: "string", bodyLimit: 65536 }, (_req: FastifyRequest, body: string, done: (error: Error | null, value?: string) => void) => done(null, body));
  fastify.addHook(
    "onRequest",
    async (req: import("fastify").FastifyRequest, reply: FastifyReply) => {
      reply
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer");
      if (req.url.startsWith("/api/guided") || req.url.startsWith("/api/admin/packs")) reply.header("Cache-Control", "no-store");
      if (req.url.startsWith("/api/voice-chat") || req.url.startsWith("/api/admin/voice-chat") || req.url.startsWith("/api/stories") || req.url.startsWith("/api/society") || req.url.startsWith("/api/study") || req.url.startsWith("/api/backpack") || req.url.startsWith("/api/starlight") || req.url.startsWith("/api/birds") || req.url.startsWith("/api/collaboration") || req.url.startsWith("/api/auth") || req.url.startsWith("/api/learning") || req.url.startsWith("/api/creations") || req.url.startsWith("/api/shop") || req.url.startsWith("/api/credits") || req.url.startsWith("/api/admin/credits") || req.url.startsWith("/api/admin/study"))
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
  await app.register(websocket, { options: { maxPayload: 128 * 1024 } });
  registerRunnerSocket(fastify, app.get(CollaborationService));
  const rooms = registerPresence(fastify, {
    db: app.get(Database),
    auth: app.get(AuthService),
    config,
  });
  app.get(PresenceHub).bind(rooms);
  await fastify.ready();
  return app;
}
