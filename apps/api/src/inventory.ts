import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Post,
  Req,
  Query,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { PoolClient } from "@island/database";
import {
  inventoryActSchema,
  inventoryStateSchema,
  type InventoryAction,
  type InventoryState,
  type ItemDefinition,
  type PhysicsForageSpot,
} from "@island/contracts";
import {
  applyGrowthEvent,
  builtinItems,
  buyUnlock,
  collectItem,
  emptyGrowth,
  type GrowthState,
} from "@island/world-core";
import { Database } from "./database.js";
import { AuthService } from "./auth.js";
import { ContentService } from "./content.js";
import { ApiError } from "./errors.js";

type Stored = InventoryState & { fresh: boolean };

@Injectable()
export class InventoryService {
  private hits = new Map<string, number[]>();
  constructor(
    @Inject(Database) private db: Database,
    @Inject(ContentService) private content: ContentService,
  ) {}

  async catalog(userId: string | null): Promise<ItemDefinition[]> {
    const [books, animals, places] = userId
      ? await Promise.all([
          this.content.booksFor(userId),
          this.content.animalsFor(userId),
          this.content.placesFor(userId),
        ])
      : [[], [], []];
    return [
      ...builtinItems(),
      ...books.map((book) => ({
        id: `book:${book.id}`,
        kind: "book" as const,
        name: book.title,
        stack: null,
      })),
      ...animals.map((animal) => ({
        id: `animal:${animal.id}`,
        kind: "animal" as const,
        name: animal.name,
        stack: null,
      })),
      ...places.map((place) => ({
        id: `place:${place.id}`,
        kind: "place" as const,
        name: place.name,
        stack: null,
      })),
    ];
  }

  async read(userId: string): Promise<Stored> {
    return this.db.transaction(async (c) => {
      await this.lock(c, userId);
      const journal = (
        await c.query("SELECT * FROM growth_journals WHERE user_id=$1", [
          userId,
        ])
      ).rows[0];
      if (!journal) return { ...blank(), fresh: true };
      const items = (
        await c.query(
          "SELECT item_id, quantity FROM inventory_items WHERE user_id=$1",
          [userId],
        )
      ).rows;
      return { ...compose(journal, items), fresh: false };
    });
  }

  async forageAvailability(
    userId: string,
    scope: ForageScope,
    spots: PhysicsForageSpot[],
  ) {
    this.limit(userId);
    const claims = forageClaims(scope),
      rows = (
        await this.db.pool.query(
          `SELECT DISTINCT ON (spot_id) spot_id,claim_id,ready_at FROM ${claims.table}
       WHERE user_id=$1 AND ${claims.column}=$2 ORDER BY spot_id,picked_at DESC`,
          [userId, scope.id],
        )
      ).rows;
    return {
      serverTime: Date.now(),
      spots: spots.map((spot) => {
        const prior = rows.find((r) => r.spot_id === spot.id);
        return {
          ...spot,
          claimId: forageClaimId(userId, scope.id, spot.id, prior?.claim_id),
          readyAt: prior ? new Date(prior.ready_at).getTime() : 0,
        };
      }),
    };
  }

  async collectForage(
    userId: string,
    scope: ForageScope,
    spotId: string,
    claimId: string,
    verify: () => Promise<PhysicsForageSpot>,
  ) {
    this.limit(userId);
    const claims = forageClaims(scope);
    return this.db.transaction(async (c) => {
      await this.lock(c, userId);
      const prior = (
        await c.query(
          `SELECT * FROM ${claims.table} WHERE user_id=$1 AND claim_id=$2`,
          [userId, claimId],
        )
      ).rows[0];
      if (prior) {
        if (prior[claims.column] !== scope.id || prior.spot_id !== spotId)
          throw new ApiError(
            409,
            "IDEMPOTENCY_KEY_REUSED",
            "拾取编号与小物件不一致，请刷新采集状态",
          );
        return {
          itemId: prior.item_id,
          readyAt: new Date(prior.ready_at).getTime(),
        };
      }
      const latest = (
        await c.query(
          `SELECT claim_id,ready_at FROM ${claims.table} WHERE user_id=$1 AND ${claims.column}=$2 AND spot_id=$3 ORDER BY picked_at DESC LIMIT 1`,
          [userId, scope.id, spotId],
        )
      ).rows[0];
      if (claimId !== forageClaimId(userId, scope.id, spotId, latest?.claim_id))
        throw new ApiError(
          409,
          "FORAGE_CHANGED",
          "采集状态已变化，请刷新后再试",
        );
      const now = (
        await c.query("SELECT clock_timestamp() AS now")
      ).rows[0].now.getTime();
      if (latest && new Date(latest.ready_at).getTime() > now)
        throw new ApiError(409, "FORAGE_COOLDOWN", "这里的小物件还在等待刷新");
      const spot = await verify(),
        readyAt = now + 180000;
      await this.apply(c, userId, claimId, {
        op: "collect",
        itemId: spot.kind,
      });
      await c.query(
        `INSERT INTO ${claims.table}(user_id,claim_id,${claims.column},spot_id,item_id,ready_at) VALUES($1,$2,$3,$4,$5,$6)`,
        [userId, claimId, scope.id, spotId, spot.kind, new Date(readyAt)],
      );
      return { itemId: spot.kind, readyAt };
    });
  }

  /** The browser's existing journal may move up once, while the cloud copy is still empty. */
  async import(userId: string, body: unknown): Promise<InventoryState> {
    this.limit(userId);
    const parsed = inventoryStateSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_INVENTORY", "背包记录格式不正确。");
    this.checkKnown(parsed.data);
    return this.db.transaction(async (c) => {
      const current = await this.lock(c, userId);
      if (!current.fresh)
        throw new ApiError(
          409,
          "ALREADY_STARTED",
          "云端已经有一份背包，没有覆盖它。",
        );
      await this.write(c, userId, parsed.data);
      return parsed.data;
    });
  }

  async act(userId: string, body: unknown): Promise<InventoryState> {
    this.limit(userId);
    const parsed = inventoryActSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_ACTION", "这个记录动作无法识别。");
    if (parsed.data.accountId && parsed.data.accountId !== userId)
      throw new ApiError(
        409,
        "ACCOUNT_CHANGED",
        "账号已切换，请返回原账号同步活动记录。",
      );
    return this.db.transaction((c) =>
      this.apply(c, userId, parsed.data.idempotencyKey, parsed.data.action),
    );
  }

  /** Server-witnessed events use a stable source identity and may join an existing layout transaction. */
  async record(
    userId: string,
    source: string,
    event: { type: string; detail?: string },
    transaction?: PoolClient,
  ) {
    const hex = createHash("sha256")
      .update(`physics-growth:${source}`)
      .digest("hex")
      .slice(0, 32)
      .split("");
    hex[12] = "5";
    hex[16] = "8";
    const h = hex.join(""),
      key = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    const action = { op: "event" as const, ...event };
    return transaction
      ? this.apply(transaction, userId, key, action)
      : this.db.transaction((c) => this.apply(c, userId, key, action));
  }

  private async apply(
    c: PoolClient,
    userId: string,
    key: string,
    action: InventoryAction,
  ): Promise<InventoryState> {
    await this.lock(c, userId);
    const hash = createHash("sha256")
      .update(JSON.stringify(action))
      .digest("hex");
    const prior = (
      await c.query(
        "SELECT result,request_hash FROM inventory_ops WHERE user_id=$1 AND key=$2",
        [userId, key],
      )
    ).rows[0];
    if (prior) {
      if (prior.request_hash && prior.request_hash !== hash)
        throw new ApiError(
          409,
          "IDEMPOTENCY_KEY_REUSED",
          "这个操作编号已用于另一项记录，请重新操作。",
        );
      return prior.result as InventoryState;
    }
    const journal = (
      await c.query("SELECT * FROM growth_journals WHERE user_id=$1", [userId])
    ).rows[0];
    const items = (
      await c.query(
        "SELECT item_id, quantity FROM inventory_items WHERE user_id=$1",
        [userId],
      )
    ).rows;
    const next = applyAction(
      journal ? compose(journal, items) : blank(),
      action,
    );
    if (Object.keys(next.counts).length > 200)
      throw new ApiError(422, "TOO_MANY_EVENTS", "记录的事情已经太多了。");
    await this.write(c, userId, next);
    await c.query(
      "INSERT INTO inventory_ops(user_id,key,result,request_hash) VALUES($1,$2,$3,$4)",
      [userId, key, JSON.stringify(next), hash],
    );
    return next;
  }

  private limit(userId: string) {
    const now = Date.now();
    const times = (this.hits.get(userId) ?? []).filter((t) => now - t < 60_000);
    if (times.length >= 120)
      throw new ApiError(429, "TOO_MANY_ACTIONS", "记事太快了，歇一会儿再试。");
    times.push(now);
    this.hits.set(userId, times);
  }

  private checkKnown(state: InventoryState) {
    const forage = new Set(
      builtinItems()
        .filter((item) => item.kind === "forage")
        .map((item) => item.id),
    );
    const unlocks = new Set(
      builtinItems()
        .filter((item) => item.kind === "unlock")
        .map((item) => item.id),
    );
    for (const id of Object.keys(state.collected))
      if (!forage.has(id))
        throw new ApiError(400, "UNKNOWN_ITEM", "背包里有不认识的小东西。");
    for (const id of Object.keys(state.owned))
      if (!unlocks.has(id))
        throw new ApiError(400, "UNKNOWN_ITEM", "背包里有不认识的小东西。");
    for (const [id, qty] of Object.entries(state.collected)) {
      const cap = builtinItems().find((item) => item.id === id)?.stack ?? 1;
      if (qty > cap)
        throw new ApiError(422, "STACK_FULL", "这一种已经装不下了。");
    }
  }

  private async lock(
    c: PoolClient,
    userId: string,
  ): Promise<{ fresh: boolean }> {
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
      `inventory:${userId}`,
    ]);
    const journal = (
      await c.query(
        "SELECT stars, counts, done FROM growth_journals WHERE user_id=$1",
        [userId],
      )
    ).rows[0];
    const items = Number(
      (
        await c.query("SELECT count(*) FROM inventory_items WHERE user_id=$1", [
          userId,
        ])
      ).rows[0].count,
    );
    if (!journal) return { fresh: true };
    const counts = journal.counts ?? {};
    const done = journal.done ?? {};
    return {
      fresh:
        journal.stars === 0 &&
        items === 0 &&
        Object.keys(counts).length === 0 &&
        Object.keys(done).length === 0,
    };
  }

  private async write(c: PoolClient, userId: string, state: InventoryState) {
    await c.query(
      `INSERT INTO growth_journals(user_id,stars,counts,done,deeds,updated_at)
       VALUES($1,$2,$3,$4,$5,now())
       ON CONFLICT(user_id) DO UPDATE SET
         stars=excluded.stars, counts=excluded.counts, done=excluded.done,
         deeds=excluded.deeds, updated_at=now()`,
      [
        userId,
        state.stars,
        JSON.stringify(state.counts),
        JSON.stringify(state.done),
        JSON.stringify(state.deeds),
      ],
    );
    await c.query("DELETE FROM inventory_items WHERE user_id=$1", [userId]);
    const rows = [
      ...Object.entries(state.collected).map(
        ([id, quantity]) => [id, quantity] as const,
      ),
      ...Object.keys(state.owned).map((id) => [id, 1] as const),
    ];
    for (const [itemId, quantity] of rows)
      await c.query(
        "INSERT INTO inventory_items(user_id,item_id,quantity) VALUES($1,$2,$3)",
        [userId, itemId, quantity],
      );
  }
}

/** Forage receipts live per scope: physics scenes in their own table, published
 * places beside their content, exploration beside its world. Identifiers come
 * from this fixed whitelist, never from request input. */
export type ForageScope =
  | { kind: "scene"; id: string }
  | { kind: "place"; id: string }
  | { kind: "exploration"; id: string };

function forageClaims(scope: ForageScope) {
  return scope.kind === "scene"
    ? { table: "physics_forage_claims", column: "scene_id" }
    : scope.kind === "place"
      ? { table: "physics_place_forage_claims", column: "place_id" }
      : { table: "physics_exploration_forage_claims", column: "world_id" };
}

// The next offer is stable across tabs/reloads; a lost response cannot create a new pickup.
function forageClaimId(
  userId: string,
  sceneId: string,
  spotId: string,
  prior = "initial",
) {
  const h = createHash("sha256")
    .update(JSON.stringify(["forage-v1", userId, sceneId, spotId, prior]))
    .digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
function blank(): InventoryState {
  const empty = emptyGrowth();
  return {
    stars: empty.stars,
    counts: empty.counts,
    done: empty.done,
    deeds: empty.deeds,
    owned: {},
    collected: {},
  };
}

function compose(
  journal: {
    stars: number;
    counts: Record<string, number>;
    done: Record<string, boolean>;
    deeds: InventoryState["deeds"];
  },
  items: { item_id: string; quantity: number }[],
): InventoryState {
  const owned: InventoryState["owned"] = {};
  const collected: InventoryState["collected"] = {};
  const unlocks = new Set(
    builtinItems()
      .filter((item) => item.kind === "unlock")
      .map((item) => item.id),
  );
  for (const item of items) {
    if (unlocks.has(item.item_id)) owned[item.item_id] = true;
    else collected[item.item_id] = item.quantity;
  }
  return {
    stars: journal.stars,
    counts: journal.counts ?? {},
    done: journal.done ?? {},
    deeds: journal.deeds ?? [],
    owned,
    collected,
  };
}

function applyAction(
  state: InventoryState,
  action: InventoryAction,
): InventoryState {
  const current = toGrowth(state);
  if (action.op === "event") {
    const next = applyGrowthEvent(current, {
      type: action.type,
      detail: action.detail,
    }).state;
    return fromGrowth(next);
  }
  if (action.op === "collect") {
    const known = builtinItems().find(
      (item) => item.id === action.itemId && item.kind === "forage",
    );
    if (!known) throw new ApiError(404, "UNKNOWN_ITEM", "没有这个小东西。");
    const next = collectItem(current, action.itemId, known.name).state;
    if ((next.collected[action.itemId] ?? 0) > (known.stack ?? 1))
      throw new ApiError(422, "STACK_FULL", "这一种已经装不下了。");
    return fromGrowth(next);
  }
  const known = builtinItems().find(
    (item) => item.id === action.itemId && item.kind === "unlock",
  );
  if (!known) throw new ApiError(404, "UNKNOWN_ITEM", "没有这个小物件。");
  const bought = buyUnlock(current, action.itemId);
  if (!bought.ok)
    throw new ApiError(
      bought.error === "已经有了。" ? 409 : 422,
      bought.error === "已经有了。" ? "ALREADY_OWNED" : "NOT_ENOUGH_STARS",
      bought.error ?? "暂时换不了。",
    );
  return fromGrowth(bought.state);
}

function toGrowth(state: InventoryState): GrowthState {
  return {
    stars: state.stars,
    counts: state.counts,
    done: state.done,
    deeds: state.deeds,
    owned: state.owned,
    collected: state.collected,
  };
}

function fromGrowth(state: GrowthState): InventoryState {
  const owned: InventoryState["owned"] = {};
  const collected: InventoryState["collected"] = {};
  for (const [id, yes] of Object.entries(state.owned))
    if (yes) owned[id] = true;
  for (const [id, qty] of Object.entries(state.collected))
    if (qty > 0) collected[id] = qty;
  return {
    stars: state.stars,
    counts: state.counts,
    done: state.done,
    deeds: state.deeds,
    owned,
    collected,
  };
}

@Controller()
export class InventoryController {
  constructor(
    @Inject(InventoryService) private inventory: InventoryService,
    @Inject(AuthService) private auth: AuthService,
  ) {}

  @Get("items")
  async items(@Req() req: FastifyRequest) {
    let userId: string | null = null;
    try {
      userId = (await this.auth.current(req)).id;
    } catch {
      userId = null;
    }
    return { items: await this.inventory.catalog(userId) };
  }

  @Get("inventory")
  async read(
    @Req() req: FastifyRequest,
    @Query("accountId") accountId?: string,
  ) {
    const user = await this.auth.current(req);
    if (accountId && accountId !== user.id)
      throw new ApiError(
        409,
        "ACCOUNT_CHANGED",
        "账号已切换，请重新打开背包。",
      );
    return this.inventory.read(user.id);
  }

  @Post("inventory/import")
  @HttpCode(200)
  async import(@Req() req: FastifyRequest, @Body() body: unknown) {
    const user = await this.auth.current(req);
    if (this.auth.config.physicsEnabled)
      throw new ApiError(
        410,
        "INVENTORY_IMPORT_REMOVED",
        "新家园使用账号背包，不再导入旧浏览器记录。",
      );
    return this.inventory.import(user.id, body);
  }

  @Post("inventory/act")
  @HttpCode(200)
  async act(@Req() req: FastifyRequest, @Body() body: unknown) {
    const user = await this.auth.current(req);
    if (this.auth.config.physicsEnabled) {
      const parsed = inventoryActSchema.safeParse(body);
      if (parsed.success) {
        const a = parsed.data.action;
        if (
          a.op === "collect" ||
          (a.op === "event" &&
            ![
              "book.opened",
              "book.page_read",
              "note.written",
              "studio.created",
            ].includes(a.type))
        )
          throw new ApiError(
            403,
            "SERVER_ACTIVITY_REQUIRED",
            "请在场景中完成这项活动。",
          );
        if (
          a.op === "buy" &&
          !["hat-starcrown", "hat-copter", "resident-wolf"].includes(a.itemId)
        )
          throw new ApiError(
            422,
            "REWARD_UNAVAILABLE",
            "这件奖励稍后开放兑换。",
          );
      }
    }
    return this.inventory.act(user.id, body);
  }
}
