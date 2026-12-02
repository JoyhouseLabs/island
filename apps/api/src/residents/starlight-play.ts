import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import {
  starlightRequestSchema,
  starlightStateSchema,
  type StarlightResponse,
  type WorldSnapshot,
} from "@island/contracts";
import {
  applyStarlight,
  emptyStarlight,
  playPlacementError,
  PlayRuleError,
} from "@island/world-core";
import { AuthService } from "../auth/auth.js";
import { Database } from "../core/database.js";
import { ApiError, uuid } from "../core/errors.js";
import { SlidingWindow } from "../core/llm.js";
import { PresenceHub } from "../core/presence.js";

@Injectable()
export class StarlightService {
  private hits = new SlidingWindow();
  constructor(
    @Inject(Database) private db: Database,
    @Inject(PresenceHub) private presence: PresenceHub,
  ) {}
  async read(
    id: string,
    user: string | null,
    token?: string,
  ): Promise<StarlightResponse> {
    uuid(id);
    const row = (
      await this.db.pool.query(
        `SELECT w.owner_id, p.sharing, p.share_token, g.state FROM worlds w
      JOIN world_scenes sc ON sc.world_id=w.id AND sc.scene_key='starlight'
      JOIN worlds p ON p.id=sc.parent_id LEFT JOIN starlight_play g ON g.world_id=w.id WHERE w.id=$1`,
        [id],
      )
    ).rows[0];
    if (
      !row ||
      (row.owner_id !== user &&
        (!token || row.sharing !== "link" || row.share_token !== token))
    )
      throw new ApiError(404, "PLAY_NOT_FOUND", "这处观星角暂未开放。");
    const state = row.state
      ? starlightStateSchema.parse(row.state)
      : emptyStarlight();
    // A share link exposes the scene's objects, never the owner's materials or battle history.
    if (row.owner_id !== user) {
      state.materials = { moonfruit: 0, branch: 0, pebble: 0 };
      state.trial = null;
      state.snacks = 0;
      state.structures = state.structures.filter((s) => s.placement !== null);
    }
    return { state, serverTime: Date.now(), message: "" };
  }
  async act(
    id: string,
    user: string,
    body: unknown,
  ): Promise<StarlightResponse> {
    uuid(id);
    if (!this.hits.allow(user, 100, 60_000))
      throw new ApiError(429, "PLAY_RATE_LIMIT", "操作太快了，稍等一会儿吧。");
    const parsed = starlightRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_PLAY_ACTION", "这个操作格式不正确。");
    const request = parsed.data;
    const hash = createHash("sha256")
      .update(JSON.stringify(request))
      .digest("hex");
    return this.db.transaction(async (c) => {
      // Lock the scene as well as the play record: terrain edits cannot race placement checks.
      const world = (
        await c.query(
          `SELECT w.snapshot, sc.parent_id FROM worlds w
        JOIN world_scenes sc ON sc.world_id=w.id AND sc.scene_key='starlight'
        WHERE w.id=$1 AND w.owner_id=$2 FOR UPDATE OF w`,
          [id, user],
        )
      ).rows[0];
      if (!world)
        throw new ApiError(404, "PLAY_NOT_FOUND", "只能修改自己的星光秘境。");
      const row = (
        await c.query(
          "SELECT state FROM starlight_play WHERE world_id=$1 FOR UPDATE",
          [id],
        )
      ).rows[0];
      const current = row
        ? starlightStateSchema.parse(row.state)
        : emptyStarlight();
      const receipt = (
        await c.query(
          "SELECT request_hash,message FROM starlight_actions WHERE world_id=$1 AND action_id=$2",
          [id, request.actionId],
        )
      ).rows[0];
      if (receipt) {
        if (receipt.request_hash !== hash)
          throw new ApiError(
            409,
            "PLAY_KEY_REUSED",
            "这次操作编号已经用于另一个操作。",
          );
        return {
          state: current,
          message: receipt.message,
          serverTime: Date.now(),
          replayed: true,
        };
      }
      if (
        request.action.op === "harvest" &&
        !this.presence.hasPlayerNear(
          world.parent_id,
          "starlight",
          user,
          request.action.position,
        )
      )
        throw new ApiError(
          409,
          "PLAYER_NOT_READY",
          "请开启化身行走，走近采摘点；连接恢复后再试。",
        );
      const now = Date.now();
      let result;
      try {
        result = applyStarlight(
          current,
          request,
          now,
          (world.snapshot as WorldSnapshot).entities,
        );
      } catch (error) {
        if (error instanceof PlayRuleError)
          throw new ApiError(
            error.code === "PLAY_CONFLICT" ? 409 : 422,
            error.code,
            error.message,
          );
        throw error;
      }
      await c.query(
        `INSERT INTO starlight_play(world_id,state) VALUES($1,$2)
        ON CONFLICT(world_id) DO UPDATE SET state=excluded.state,updated_at=now()`,
        [id, JSON.stringify(result.state)],
      );
      const delta = Object.fromEntries(
        Object.entries(result.state.materials).map(([key, value]) => [
          key,
          value - current.materials[key as keyof typeof current.materials],
        ]),
      );
      await c.query(
        `INSERT INTO starlight_actions(world_id,action_id,actor_id,request_hash,revision,message,material_delta)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [
          id,
          request.actionId,
          user,
          hash,
          result.state.revision,
          result.message,
          JSON.stringify(delta),
        ],
      );
      return { ...result, serverTime: now };
    });
  }
}
@Controller("starlight")
export class StarlightController {
  constructor(
    @Inject(StarlightService) private play: StarlightService,
    @Inject(AuthService) private auth: AuthService,
  ) {}
  @Get(":id")
  async read(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Query("token") token?: string,
  ) {
    let user: string | null = null;
    try {
      user = (await this.auth.current(req)).id;
    } catch {
      /* Read-only shared scenes still require their live share token. */
    }
    return this.play.read(id, user, token);
  }
  @Post(":id/actions")
  @HttpCode(200)
  async act(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const user = await this.auth.current(req);
    return this.play.act(id, user.id, body);
  }
}

/** Called while the world's row lock is held by the ordinary layout save path. */
export async function verifyStarlightLayout(
  c: import("@island/database").PoolClient,
  worldId: string,
  snapshot: WorldSnapshot,
) {
  if (snapshot.scene !== "starlight") return;
  const row = (
    await c.query("SELECT state FROM starlight_play WHERE world_id=$1", [
      worldId,
    ])
  ).rows[0];
  if (!row) return;
  const state = starlightStateSchema.parse(row.state);
  for (const item of state.structures) {
    if (!item.placement) continue;
    const error = playPlacementError(
      state,
      item.id,
      item.placement,
      snapshot.entities,
    );
    if (error)
      throw new ApiError(
        422,
        "STARLIGHT_LAYOUT_BLOCKED",
        "会挡住观星角作品，请先移动作品或换个位置布置。",
      );
  }
}
