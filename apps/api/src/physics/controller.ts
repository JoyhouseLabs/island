import { ApiError } from "../errors.js";
import { ContentService } from "../content.js";
import { requireFeature } from "../features.js";
import { PhysicsAvatars } from "./avatars.js";
import { physicsSceneDefinitions } from "@island/physics-core";
import { PhysicsBundles } from "./bundles.js";
import { PhysicsContent } from "./content.js";
import {
  Controller,
  Get,
  Post,
  Put,
  Param,
  Query,
  Body,
  Req,
  Inject,
  HttpCode,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { AuthService } from "../auth.js";
import { CONFIG, type Config } from "../config.js";
import { PhysicsAssets } from "./assets.js";
import { PhysicsStore } from "./store.js";
import { PhysicsRooms } from "./rooms.js";
import { PHYSICS_RULES_VERSION, physicsBudgets } from "@island/contracts";

@Controller("physics")
export class PhysicsController {
  constructor(
    @Inject(PhysicsStore) private store: PhysicsStore,
    @Inject(PhysicsAvatars) private avatars: PhysicsAvatars,
    @Inject(PhysicsAssets) private assets: PhysicsAssets,
    @Inject(PhysicsContent) private content: PhysicsContent,
    @Inject(PhysicsBundles) private bundles: PhysicsBundles,
    @Inject(PhysicsRooms) private rooms: PhysicsRooms,
    @Inject(ContentService) private contentCatalog: ContentService,
    @Inject(AuthService) private auth: AuthService,
    @Inject(CONFIG) private config: Config,
  ) {}
  @Post("home") @HttpCode(200) async home(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    return this.store.home(await this.auth.current(req), body);
  }
  @Get("avatar") async avatar(
    @Req() req: FastifyRequest,
    @Query("accountId") accountId?: string,
  ) {
    this.store.enabled();
    const user = await this.auth.current(req);
    if (accountId && accountId !== user.id)
      throw new ApiError(
        409,
        "ACCOUNT_CHANGED",
        "账号已切换，请重新打开装扮。",
      );
    return this.avatars.read(user.id);
  }
  @Put("avatar") async saveAvatar(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    this.store.enabled();
    return this.avatars.save((await this.auth.current(req)).id, body);
  }
  @Get("config") configStatus() {
    return {
      enabled: !!this.config.physicsEnabled,
      maintenance: !!this.config.physicsMaintenance,
      maxRooms: this.config.physicsMaxRooms ?? 2,
      schemaVersion: 4,
      physicsVersion: PHYSICS_RULES_VERSION,
      budgets: physicsBudgets,
      scenes: this.config.physicsEnabled
        ? physicsSceneDefinitions.map(
            ({ key, id, version, name, description }) => ({
              key,
              id,
              version,
              name,
              description,
            }),
          )
        : [],
      dynamicInteractions: !!this.config.physicsEnabled,
      behaviors: !!this.config.physicsEnabled,
    };
  }
  @Get("scenes/:id/cards") async cards(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Query("accountId") accountId: string,
    @Query("t") token?: string,
  ) {
    this.store.enabled();
    requireFeature("cards");
    const user = await this.auth.current(req);
    if (accountId !== user.id)
      throw new ApiError(409, "ACCOUNT_CHANGED", "账号已切换，请重新打开图鉴");
    const scene = await this.store.scene(id, user.id, token);
    return { cards: await this.contentCatalog.cardsFor(scene.owner_id) };
  }
  @Get("scenes/:id/forage") forage(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Query() query: unknown,
  ) {
    return this.rooms.forage(req, id, query);
  }
  @Post("scenes/:id/forage") @HttpCode(200) collectForage(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.rooms.forage(req, id, body, true);
  }
  @Get("scenes/:id/export") async exportScene(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Query("connectionId") connectionId?: string,
  ) {
    if (connectionId) return this.rooms.exportBundle(req, id, connectionId);
    return this.bundles.exportSaved(id, (await this.auth.current(req)).id);
  }
  @Post("scenes/:id/import") @HttpCode(200) async importScene(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.rooms.importBundle(req, id, body);
  }
  @Get("scenes/:id/import-backups") async importBackups(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.bundles.backups(id, (await this.auth.current(req)).id);
  }
  @Get("scenes/:id/import-backups/:commandId") async importBackup(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Param("commandId") commandId: string,
  ) {
    return this.bundles.backup(
      id,
      (await this.auth.current(req)).id,
      commandId,
    );
  }
  @Get("texts") async texts(@Req() req: FastifyRequest) {
    this.store.enabled();
    return this.content.list((await this.auth.current(req)).id);
  }
  @Post("texts") @HttpCode(200) async saveText(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    this.store.enabled();
    return this.content.save((await this.auth.current(req)).id, body);
  }
  @Get("texts/:id/versions/:version") async text(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Param("version") version: string,
  ) {
    this.store.enabled();
    return this.content.read((await this.auth.current(req)).id, id, version);
  }
  @Get("scenes/:id/objects/:objectId/content") async displayed(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Param("objectId") objectId: string,
    @Query("t") token?: string,
  ) {
    return this.content.displayed(
      id,
      objectId,
      (await this.auth.current(req)).id,
      token,
    );
  }
  @Get("catalog") async catalog(@Req() req: FastifyRequest) {
    this.store.enabled();
    return this.assets.catalog((await this.auth.current(req)).id);
  }
  @Get("creations") async creations(@Req() req: FastifyRequest) {
    this.store.enabled();
    return this.assets.creations((await this.auth.current(req)).id);
  }
  @Post("creations") @HttpCode(200) async saveCreation(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    this.store.enabled();
    return this.assets.saveCreation((await this.auth.current(req)).id, body);
  }
  @Get("worlds") async list(@Req() req: FastifyRequest) {
    return this.store.list((await this.auth.current(req)).id);
  }
  @Post("worlds") async create(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    return this.store.create(await this.auth.current(req), body);
  }
  @Post("worlds/:id/scenes/:key") @HttpCode(200) async openScene(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Param("key") key: string,
  ) {
    return this.store.openScene(id, (await this.auth.current(req)).id, key);
  }
  @Get("worlds/:id") async world(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Query("t") token?: string,
  ) {
    return this.store.world(id, (await this.auth.current(req)).id, token);
  }
  @Put("worlds/:id/sharing") async sharing(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const result = await this.store.sharing(
      id,
      (await this.auth.current(req)).id,
      body,
    );
    await this.rooms.revokeWorld(id, result.accessRevision);
    return result;
  }
}
