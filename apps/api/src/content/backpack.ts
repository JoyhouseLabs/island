import {
  Controller,
  Get,
  Inject,
  Injectable,
  Query,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import {
  starlightStateSchema,
  type BackpackState,
  type BackpackSource,
} from "@island/contracts";
import { emptyStarlight } from "@island/world-core";
import { Database } from "../core/database.js";
import { AuthService } from "../auth/auth.js";
import { InventoryService } from "./inventory.js";
import { ApiError, uuid } from "../core/errors.js";

async function source<T>(read: () => Promise<T>): Promise<BackpackSource<T>> {
  try {
    return {
      status: "ready",
      data: await read(),
      readAt: new Date().toISOString(),
    };
  } catch {
    return { status: "error", message: "暂时无法读取，请重试。" };
  }
}
@Injectable()
export class BackpackService {
  constructor(
    @Inject(Database) private db: Database,
    @Inject(InventoryService) private inventory: InventoryService,
  ) {}
  async read(userId: string, selected?: string): Promise<BackpackState> {
    if (selected !== undefined) uuid(selected);
    const homes = (
      await this.db.pool.query(
        `SELECT w.id, w.snapshot->>'name' AS name FROM worlds w WHERE w.owner_id=$1
       AND w.snapshot->>'schemaVersion'='3' AND NOT EXISTS(SELECT 1 FROM world_scenes s WHERE s.world_id=w.id)
       ORDER BY w.updated_at DESC,w.id`,
        [userId],
      )
    ).rows as BackpackState["homes"];
    if (selected && !homes.some((h) => h.id === selected))
      throw new ApiError(404, "HOME_NOT_FOUND", "只能查看自己家园的背包。");
    const homeWorldId = selected ?? homes[0]?.id ?? null;
    const [collection, furniture, starlight] = await Promise.all([
      source(() => this.inventory.read(userId)),
      source(
        async () =>
          (
            await this.db.pool.query(
              'SELECT id,item_id AS "itemId",world_id AS "worldId" FROM shop_furniture WHERE user_id=$1 ORDER BY created_at,id',
              [userId],
            )
          ).rows as Extract<
            BackpackState["furniture"],
            { status: "ready" }
          >["data"],
      ),
      source(async () => {
        const row = homeWorldId
          ? (
              await this.db.pool.query(
                `SELECT w.id, p.state, p.updated_at FROM world_scenes s JOIN worlds w ON w.id=s.world_id
           LEFT JOIN starlight_play p ON p.world_id=w.id
           WHERE s.parent_id=$1 AND s.scene_key='starlight' AND w.owner_id=$2`,
                [homeWorldId, userId],
              )
            ).rows[0]
          : null;
        return {
          worldId: row?.id ?? null,
          updatedAt: row?.updated_at?.toISOString() ?? null,
          state: row?.state
            ? starlightStateSchema.parse(row.state)
            : emptyStarlight(),
        };
      }),
    ]);
    return { userId, homes, homeWorldId, collection, furniture, starlight };
  }
}
@Controller("backpack")
export class BackpackController {
  constructor(
    @Inject(AuthService) private auth: AuthService,
    @Inject(BackpackService) private backpack: BackpackService,
  ) {}
  @Get()
  async read(
    @Req() req: FastifyRequest,
    @Query("homeWorldId") homeWorldId?: string,
  ) {
    return this.backpack.read((await this.auth.current(req)).id, homeWorldId);
  }
}
