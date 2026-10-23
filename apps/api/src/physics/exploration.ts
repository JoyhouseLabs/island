import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Put,
  Param,
  Query,
  Req,
  Inject,
  Injectable,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import {
  collectAccountForageSchema,
  explorationForageContextSchema,
  type PhysicsForageSpot,
} from "@island/contracts";
import {
  wildForageChunk,
  wildForageSpots,
  wildRing,
  type ChunkCoord,
} from "@island/world-core";
import { Database } from "../database.js";
import { AuthService } from "../auth.js";
import { ApiError, uuid } from "../errors.js";
import { InventoryService } from "../inventory.js";
import { readExploration, saveExploration } from "../exploration-records.js";
import { PhysicsStore } from "./store.js";

@Injectable()
export class PhysicsExplorations {
  constructor(
    @Inject(Database) private db: Database,
    @Inject(PhysicsStore) private worlds: PhysicsStore,
    @Inject(InventoryService) private inventory: InventoryService,
  ) {}
  private async access(id: string, owner: string) {
    this.worlds.enabled();
    const owned = await this.db.pool.query(
      "SELECT id FROM physics_worlds WHERE id=$1 AND owner_id=$2",
      [uuid(id), owner],
    );
    if (!owned.rowCount)
      throw new ApiError(404, "WORLD_NOT_FOUND", "找不到自己的家园");
    // Stable for this new world and generator; independent of historical snapshots.
    return createHash("sha256")
      .update(`core:wilderness@2:${owned.rows[0].id}`)
      .digest()
      .readInt32LE(0);
  }
  async read(id: string, owner: string) {
    const seed = await this.access(id, owner);
    return {
      seed,
      ...(await readExploration(this.db, "physics_explorations", id)),
    };
  }
  async save(id: string, owner: string, body: unknown) {
    const seed = await this.access(id, owner);
    return {
      seed,
      ...(await saveExploration(
        this.db,
        "physics_explorations",
        id,
        seed,
        body,
      )),
    };
  }
  /** Exploration forage regenerates the same chunk ring from the world seed;
   * receipts, cooldowns and idempotency follow the shared account scope. */
  async forage(id: string, owner: string, input: unknown, collect = false) {
    if (collect) {
      const parsed = collectAccountForageSchema.safeParse(input);
      if (!parsed.success)
        throw new ApiError(400, "INVALID_ACTION", "请重新进入外围探索");
      const claim = parsed.data;
      if (claim.accountId !== owner)
        throw new ApiError(
          409,
          "ACCOUNT_CHANGED",
          "账号已切换，请重新进入外围探索",
        );
      const seed = await this.access(id, owner);
      return this.inventory.collectForage(
        owner,
        { kind: "exploration", id },
        claim.spotId,
        claim.claimId,
        async () => {
          // The spot id names its chunk, so only real spots of this exact world pay out.
          const chunk = wildForageChunk(claim.spotId),
            spot =
              chunk &&
              wildForageSpots(seed, chunk).find((s) => s.id === claim.spotId);
          if (!spot)
            throw new ApiError(
              422,
              "FORAGE_OUT_OF_REACH",
              "这里没有这件小物件，请重新走进区域再拾取",
            );
          return spot;
        },
      );
    }
    const parsed = explorationForageContextSchema.safeParse(input);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_ACTION", "请重新进入外围探索");
    if (parsed.data.accountId !== owner)
      throw new ApiError(
        409,
        "ACCOUNT_CHANGED",
        "账号已切换，请重新进入外围探索",
      );
    const seed = await this.access(id, owner),
      [rawX, rawZ] = parsed.data.chunk.split(","),
      center: ChunkCoord = { x: Number(rawX), z: Number(rawZ) };
    return this.inventory.forageAvailability(
      owner,
      { kind: "exploration", id },
      wildRing(center, 1).flatMap((c) => wildForageSpots(seed, c)),
    );
  }
}
@Controller("physics/worlds/:id/exploration")
export class PhysicsExplorationController {
  constructor(
    @Inject(PhysicsExplorations) private service: PhysicsExplorations,
    @Inject(AuthService) private auth: AuthService,
  ) {}
  @Get() @Header("Cache-Control", "no-store") async read(
    @Param("id") id: string,
    @Req() req: FastifyRequest,
  ) {
    return this.service.read(id, (await this.auth.current(req)).id);
  }
  @Put() async save(
    @Param("id") id: string,
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    return this.service.save(id, (await this.auth.current(req)).id, body);
  }
  @Get("forage") @Header("Cache-Control", "no-store") async forage(
    @Param("id") id: string,
    @Query() query: unknown,
    @Req() req: FastifyRequest,
  ) {
    return this.service.forage(id, (await this.auth.current(req)).id, query);
  }
  @Post("forage") @HttpCode(200) async collectForage(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    return this.service.forage(
      id,
      (await this.auth.current(req)).id,
      body,
      true,
    );
  }
}
