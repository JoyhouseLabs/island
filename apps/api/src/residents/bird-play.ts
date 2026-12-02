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
import { createHash, randomInt } from "node:crypto";
import type { FastifyRequest } from "fastify";
import {
  birdRequestSchema,
  type BirdResponse,
  type WorldSnapshot,
} from "@island/contracts";
import {
  applyBirdPlay,
  birdGiftReady,
  birdInRange,
  BirdRuleError,
  catchTarget,
  emptyBirdPlay,
  readBirdPlay,
} from "@island/world-core";
import { AuthService } from "../auth/auth.js";
import { Database } from "../core/database.js";
import { ApiError, uuid } from "../core/errors.js";
import { requireFeature } from "../core/features.js";
import { SlidingWindow } from "../core/llm.js";
import { PresenceHub } from "../core/presence.js";

/**
 * Catching the island's animals on an owner's main island — the two wild
 * birds and every other named resident — and letting them go again. Every
 * throw is decided here and written once; the client only asks and shows the
 * result. The module kept its name from when there were only the two birds.
 */
@Injectable()
export class BirdService {
  private hits = new SlidingWindow();
  /** Luck comes from the process, never from the request. Tests replace it. */
  roll: () => number = () => randomInt(0, 1_000_000) / 1_000_000;
  constructor(
    @Inject(Database) private db: Database,
    @Inject(PresenceHub) private presence: PresenceHub,
  ) {}
  async read(
    id: string,
    user: string | null,
    token?: string,
  ): Promise<BirdResponse> {
    uuid(id);
    const row = (
      await this.db.pool.query(
        `SELECT owner_id, sharing, share_token, state FROM worlds w
      LEFT JOIN bird_play b ON b.world_id=w.id
      WHERE w.id=$1 AND w.snapshot->>'scene'='island'`,
        [id],
      )
    ).rows[0];
    if (
      !row ||
      (row.owner_id !== user &&
        (!token || row.sharing !== "link" || row.share_token !== token))
    )
      throw new ApiError(404, "BIRDS_NOT_FOUND", "这座岛上的伙伴暂时不在。");
    const now = Date.now();
    const state = row.state ? readBirdPlay(row.state) : emptyBirdPlay();
    // Balls, catches and the log are the same for everyone in the room; only
    // the owner is offered the free ball of the day. A record written in the
    // older shape (two birds only) is read as the current one; it is stored
    // in that shape at its next change.

    return {
      state,
      serverTime: now,
      message: "",
      giftReady: row.owner_id === user && birdGiftReady(state, now),
    };
  }
  async act(id: string, user: string, body: unknown): Promise<BirdResponse> {
    uuid(id);
    if (!this.hits.allow(user, 100, 60_000))
      throw new ApiError(429, "BIRD_RATE_LIMIT", "操作太快了，稍等一会儿吧。");
    const parsed = birdRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_BIRD_ACTION", "这个操作格式不正确。");
    const request = parsed.data;
    const hash = createHash("sha256")
      .update(JSON.stringify(request))
      .digest("hex");
    return this.db.transaction(async (c) => {
      const world = (
        await c.query(
          `SELECT snapshot FROM worlds
        WHERE id=$1 AND owner_id=$2 AND snapshot->>'scene'='island' FOR UPDATE`,
          [id, user],
        )
      ).rows[0];
      if (!world)
        throw new ApiError(404, "BIRDS_NOT_FOUND", "只能在自己的岛上投精灵球。");
      const row = (
        await c.query(
          "SELECT state FROM bird_play WHERE world_id=$1 FOR UPDATE",
          [id],
        )
      ).rows[0];
      const current = row ? readBirdPlay(row.state) : emptyBirdPlay();
      const receipt = (
        await c.query(
          "SELECT request_hash,message,outcome FROM bird_actions WHERE world_id=$1 AND action_id=$2",
          [id, request.actionId],
        )
      ).rows[0];
      if (receipt) {
        if (receipt.request_hash !== hash)
          throw new ApiError(
            409,
            "BIRD_KEY_REUSED",
            "这次操作编号已经用于另一个操作。",
          );
        const now = Date.now();
        return {
          state: current,
          serverTime: now,
          message: receipt.message,
          replayed: true,
          outcome: receipt.outcome ?? undefined,
          giftReady: birdGiftReady(current, now),
        };
      }
      // A ball may only be thrown from where the owner's walking avatar
      // really stands, not from coordinates typed into a request. For a wild
      // bird that is its perch or its meadow; for any other resident the
      // whole area around its home that it may have wandered to — the server
      // knows where homes are, not where each animal is this second. Letting
      // one go needs no more than being the owner.
      if (request.action.op === "throw") {
        const target = request.action.target;
        // Well-formed, but nobody stands for it: said before "go closer", which would be no advice.
        if (!catchTarget(target))
          throw new ApiError(409, "BIRD_UNKNOWN", "岛上没有这位伙伴。");
        if (
          !this.presence.hasPlayerWhere(id, "island", user, (point) =>
            birdInRange(target, point),
          )
        )
          throw new ApiError(
            409,
            "PLAYER_NOT_NEAR",
            "请走近它，再投精灵球。",
          );
      }
      const now = Date.now();
      let result;
      try {
        result = applyBirdPlay(current, request, now, {
          weather: (world.snapshot as WorldSnapshot).environment?.weather,
          roll: this.roll,
        });
      } catch (error) {
        if (error instanceof BirdRuleError)
          throw new ApiError(409, error.code, error.message);
        throw error;
      }
      await c.query(
        `INSERT INTO bird_play(world_id,state) VALUES($1,$2)
        ON CONFLICT(world_id) DO UPDATE SET state=excluded.state,updated_at=now()`,
        [id, JSON.stringify(result.state)],
      );
      await c.query(
        `INSERT INTO bird_actions(world_id,action_id,actor_id,request_hash,revision,message,outcome)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [
          id,
          request.actionId,
          user,
          hash,
          result.state.revision,
          result.message,
          result.outcome ? JSON.stringify(result.outcome) : null,
        ],
      );
      return { ...result, serverTime: now, giftReady: birdGiftReady(result.state, now) };
    });
  }
}
@Controller("birds")
export class BirdController {
  constructor(
    @Inject(BirdService) private birds: BirdService,
    @Inject(AuthService) private auth: AuthService,
  ) {}
  @Get(":id")
  async read(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Query("token") token?: string,
  ) {
    requireFeature("birds");
    let user: string | null = null;
    try {
      user = (await this.auth.current(req)).id;
    } catch {
      /* Visitors holding the live share token may read what the owner has caught. */
    }
    return this.birds.read(id, user, token);
  }
  @Post(":id/actions")
  @HttpCode(200)
  async act(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    requireFeature("birds");
    const user = await this.auth.current(req);
    return this.birds.act(id, user.id, body);
  }
}
