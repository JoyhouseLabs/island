import { PhysicsActivitiesController } from "./physics/activities.js";
import { PhysicsExplorations, PhysicsExplorationController } from "./physics/exploration.js";
import { PhysicsAvatars } from "./physics/avatars.js";
import { PhysicsBundles } from "./physics/bundles.js";
import { PhysicsContent } from "./physics/content.js";
import { PhysicsAssets } from "./physics/assets.js";
import { PhysicsController } from "./physics/controller.js";
import { PhysicsStore } from "./physics/store.js";
import { PhysicsRooms } from "./physics/rooms.js";
import { CreationsService, CreationsController } from "./creations.js";
import { TrainingController, TrainingService } from "./training.js";
import { CreditsService, CreditsController, AdminCreditsController } from "./credits.js";
import { WechatPay } from "./wechat-pay.js";
import { ShopService, ShopController } from "./shop.js";
import "reflect-metadata";
import { ExplorationController, ExplorationService } from "./exploration.js";
import { LearningController, LearningService } from "./learning.js";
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
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { CONFIG, loadConfig, type Config } from "./config.js";
import { Database } from "./database.js";
import { AuthService, AuthController } from "./auth.js";
import { JoyhouseAuthController } from "./joyhouse-auth.js";
import { SceneContentService, SceneContentController } from "./scene-content.js";
import { CapabilitiesController } from "./building.js";
import { WorldsService, WorldsController } from "./worlds.js";
import { ContentService, ContentController } from "./content.js";
import { AdminService, AdminController } from "./admin.js";
import { LlmService } from "./llm.js";
import { NpcService, NpcController, IntelligenceController } from "./npc.js";
import { TutorService, TutorController } from "./tutor.js";
import { ReadingService, ReadingController } from "./reading.js";
import { StudioService, StudioController } from "./studio.js";
import { InventoryService, InventoryController } from "./inventory.js";
import { registerPresence, PresenceHub } from "./presence.js";
import { ApiError } from "./errors.js";
import type { AssetManifest } from "@island/contracts";
/**
 * 核心素材不从开源子模块目录读取。`pnpm assets:prepare` 生成客户端
 * 素材后，复制到本仓库 data/core-assets（或 CORE_ASSETS_DIR），
 * 部署时只需带上这个目录。
 */
const assetRoot = process.env.CORE_ASSETS_DIR
  ? resolve(process.env.CORE_ASSETS_DIR)
  : fileURLToPath(new URL("../../../data/core-assets/", import.meta.url));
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
    if (!a || !/^[\w.-]+$/.test(a.file))
      throw new ApiError(404, "ASSET_NOT_FOUND", "资源不存在。");
    const path = resolve(assetRoot, a.file);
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
      PhysicsController,
      PhysicsActivitiesController,
      CapabilitiesController, SceneContentController,
      AuthController,
      LearningController,
      TrainingController,
      JoyhouseAuthController,
      WorldsController,
      ExplorationController,
      PhysicsExplorationController,
      HealthContentController,
      TutorController,
      ContentController,
      AdminController,
      NpcController,
      IntelligenceController,
      ReadingController,
      StudioController,
      InventoryController,
      CreationsController,
      ShopController, CreditsController, AdminCreditsController,
    ],
    providers: [
      PhysicsAvatars, PhysicsStore, PhysicsRooms, PhysicsAssets, PhysicsContent, PhysicsBundles,
      SceneContentService,
      { provide: CONFIG, useValue: config },
      PresenceHub,
      Database,
      AuthService,
      LearningService,
      TrainingService,
      WorldsService,
      ExplorationService,
      PhysicsExplorations,
      TutorService,
      ContentService,
      AdminService,
      LlmService,
      NpcService,
      ReadingService,
      StudioService,
      InventoryService,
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
  fastify.addHook("onRoute", (route) => {
    if (route.url === "/api/physics/scenes/:id/import") route.bodyLimit = 8 * 1024 * 1024 + 4096;
  });
  fastify.addHook(
    "onRequest",
    async (req: import("fastify").FastifyRequest, reply: FastifyReply) => {
      reply
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer");
      if (req.url.startsWith("/api/physics") || req.url.startsWith("/api/auth") || req.url.startsWith("/api/learning") || req.url.startsWith("/api/creations") || req.url.startsWith("/api/shop") || req.url.startsWith("/api/credits") || req.url.startsWith("/api/admin/credits"))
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
      if (config.legacyWorldWritesDisabled &&
          ["POST", "PUT", "PATCH", "DELETE"].includes(req.method) &&
          /^\/api\/worlds(?:\/|\?|$)/.test(req.url))
        return reply.header("Cache-Control", "no-store").status(409).send({
          error: { code: "WORLD_UPGRADE_REQUIRED", message: "家园已升级，请刷新页面进入新的家园。旧存档已停止写入。" },
        });
      if (config.physicsMaintenance && /^\/api\/physics(?:\/|\?|$)/.test(req.url) &&
          req.url.split("?")[0] !== "/api/physics/config")
        return reply.status(503).send({
          error: { code: "PHYSICS_MAINTENANCE", message: "家园正在维护，请稍后重试。已保存的家园仍安全保留。" },
        });
    },
  );
  await app.init();
  await app.get(Database).startRealtime();
  // Realtime presence rides on the raw fastify instance (Nest has no
  // controller there), so it must register after DI is live but before
  // ready(). The websocket plugin decorates the route handling itself.
  await app.register(websocket, { options: { maxPayload: 4096 } });
  const rooms = registerPresence(fastify, {
    db: app.get(Database),
    auth: app.get(AuthService),
    config,
  });
  app.get(PresenceHub).bind(rooms);
  app.get(PhysicsRooms).register(fastify);
  await fastify.ready();
  return app;
}
