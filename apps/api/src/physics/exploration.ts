import {
  Body,
  Controller,
  Get,
  Header,
  Put,
  Param,
  Req,
  Inject,
  Injectable,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { Database } from "../database.js";
import { AuthService } from "../auth.js";
import { ApiError, uuid } from "../errors.js";
import { readExploration, saveExploration } from "../exploration-records.js";
import { PhysicsStore } from "./store.js";

@Injectable()
export class PhysicsExplorations {
  constructor(
    @Inject(Database) private db: Database,
    @Inject(PhysicsStore) private worlds: PhysicsStore,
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
}
