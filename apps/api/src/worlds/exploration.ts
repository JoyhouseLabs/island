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
import { createHash } from "node:crypto";
import {
  saveExplorationSchema,
  type ExplorationRecord,
} from "@island/contracts";
import { Database } from "../core/database.js";
import { AuthService } from "../auth/auth.js";
import { ApiError, uuid } from "../core/errors.js";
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
    const row = (
      await this.db.pool.query(
        "SELECT * FROM world_explorations WHERE world_id=$1",
        [id],
      )
    ).rows[0];
    return row
      ? {
          revision: row.revision,
          state: row.state,
          mutationId: row.mutation_id,
        }
      : { revision: 0, state: null, mutationId: null };
  }
  async save(
    id: string,
    owner: string,
    body: unknown,
  ): Promise<ExplorationRecord> {
    const seed = await this.access(id, owner),
      parsed = saveExplorationSchema.safeParse(body);
    if (!parsed.success || parsed.data.state.seed !== seed)
      throw new ApiError(
        400,
        "INVALID_EXPLORATION",
        "探索进度的版本、种子或坐标无效。",
      );
    const request = parsed.data,
      hash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
    return this.db.transaction(async (c) => {
      await c.query(
        "INSERT INTO world_explorations(world_id) VALUES($1) ON CONFLICT DO NOTHING",
        [id],
      );
      const current = (
        await c.query(
          "SELECT * FROM world_explorations WHERE world_id=$1 FOR UPDATE",
          [id],
        )
      ).rows[0];
      if (current.mutation_id === request.mutationId) {
        if (current.request_hash !== hash)
          throw new ApiError(
            409,
            "EXPLORATION_REPLAY_MISMATCH",
            "保存请求编号已被使用。",
          );
        return {
          revision: current.revision,
          state: current.state,
          mutationId: current.mutation_id,
        };
      }
      if (current.revision !== request.revision)
        throw new ApiError(
          409,
          "EXPLORATION_CONFLICT",
          "另一台设备更新了探索进度，本机记录已保留。",
        );
      const state = {
        ...request.state,
        discoveries: [...new Set(request.state.discoveries)],
        explored: [
          ...new Map(
            request.state.explored.map((p) => [`${p.x},${p.z}`, p]),
          ).values(),
        ],
      };
      const row = (
        await c.query(
          "UPDATE world_explorations SET revision=revision+1,state=$2,mutation_id=$3,request_hash=$4,updated_at=now() WHERE world_id=$1 RETURNING *",
          [id, JSON.stringify(state), request.mutationId, hash],
        )
      ).rows[0];
      return {
        revision: row.revision,
        state: row.state,
        mutationId: row.mutation_id,
      };
    });
  }
}
@Controller("worlds/:id/exploration")
export class ExplorationController {
  constructor(
    @Inject(ExplorationService) private service: ExplorationService,
    @Inject(AuthService) private auth: AuthService,
  ) {}
  @Get()
  @Header("Cache-Control", "no-store") async read(@Param("id") id: string, @Req() req: FastifyRequest) {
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
