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
import type { FastifyRequest } from "fastify";
import { readExploration, saveExploration } from "./exploration-records.js";
import { type ExplorationRecord } from "@island/contracts";
import { Database } from "./database.js";
import { AuthService } from "./auth.js";
import { ApiError, uuid } from "./errors.js";
@Injectable()
export class ExplorationService {
  constructor(@Inject(Database) private db: Database) {}
  async access(id: string, owner: string) {
    const row = (
      await this.db.pool.query(
        `SELECT snapshot FROM worlds w WHERE id=$1 AND owner_id=$2 AND NOT EXISTS (SELECT 1 FROM world_scenes s WHERE s.world_id=w.id)`,
        [uuid(id), owner],
      )
    ).rows[0];
    if (!row) throw new ApiError(404, "WORLD_NOT_FOUND", "找不到这个家园。");
    return row.snapshot.seed as number;
  }
  async read(id: string, owner: string): Promise<ExplorationRecord> {
    await this.access(id, owner);
    return readExploration(this.db, "world_explorations", id);
  }
  async save(
    id: string,
    owner: string,
    body: unknown,
  ): Promise<ExplorationRecord> {
    const seed = await this.access(id, owner);
    return saveExploration(this.db, "world_explorations", id, seed, body);
  }
}
@Controller("worlds/:id/exploration")
export class ExplorationController {
  constructor(
    @Inject(ExplorationService) private service: ExplorationService,
    @Inject(AuthService) private auth: AuthService,
  ) {}
  @Get()
  @Header("Cache-Control", "no-store")
  async read(@Param("id") id: string, @Req() req: FastifyRequest) {
    const user = await this.auth.current(req);
    return this.service.read(id, user.id);
  }
  @Put() async save(
    @Param("id") id: string,
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    const user = await this.auth.current(req);
    return this.service.save(id, user.id, body);
  }
}
