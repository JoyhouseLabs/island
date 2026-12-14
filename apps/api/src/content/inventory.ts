import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Post,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import type { PoolClient } from "@island/database";
import {
  inventoryActSchema,
  inventoryStateSchema,
  type InventoryAction,
  type InventoryState,
  type ItemDefinition,
} from "@island/contracts";
import {
  applyGrowthEvent,
  builtinItems,
  buyUnlock,
  collectItem,
  emptyGrowth,
  goalEvent,
  isServerEvent,
  starterTasks,
  serverEvents,
  type Completion,
} from "@island/world-core";
import {
  blank,
  compose,
  fromGrowth,
  lockJournal,
  recordEvent,
  toGrowth,
  writeJournal,
} from "./journal.js";
import { Database } from "../core/database.js";
import { AuthService } from "../auth/auth.js";
import { ContentService } from "./content.js";
import { ApiError } from "../core/errors.js";
import { SlidingWindow } from "../core/llm.js";

type Stored = InventoryState & { fresh: boolean };
const isStudyEvent = (type: string) => type.startsWith("study.");
const isServerSet = (type: string) => serverEvents.includes(type);
const withGoal = (is: (type: string) => boolean) =>
  starterTasks.filter((task) => is(goalEvent(task.goal).event));
const studyTaskIds = withGoal(isStudyEvent).map((task) => task.id);
/** The tasks the server completes on its own word, and all each of them grants. */
const serverOwned = new Set(
  withGoal(isServerSet).flatMap((task) => [task.id, ...task.rewards]),
);

@Injectable()
export class InventoryService {
  private hits = new SlidingWindow();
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
    const journal = (
      await this.db.pool.query("SELECT * FROM growth_journals WHERE user_id=$1", [
        userId,
      ])
    ).rows[0];
    if (!journal) return { ...blank(), fresh: true };
    const items = (
      await this.db.pool.query(
        "SELECT item_id, quantity FROM inventory_items WHERE user_id=$1",
        [userId],
      )
    ).rows;
    return { ...compose(journal, items), fresh: false };
  }

  /** The browser's existing journal may move up once, while the cloud copy is still empty. */
  async import(userId: string, body: unknown): Promise<InventoryState> {
    this.limit(userId);
    const parsed = inventoryStateSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_INVENTORY", "背包记录格式不正确。");
    if (
      Object.keys(parsed.data.counts).some(isStudyEvent) ||
      studyTaskIds.some((id) => Object.hasOwn(parsed.data.done, id))
    )
      throw new ApiError(403, "EVENT_NOT_YOURS", "学习进度由伙伴替你记下。");
    // So is a creation standing on the island or a book read to its end: the
    // server writes those when it sees them, and takes nobody's word for
    // them — not as a count, which the next deed would complete a task from,
    // nor as a completion or a badge.
    if (
      // A count is keyed by its event and detail: "book.finished:<book id>".
      Object.keys(parsed.data.counts).some((key) => isServerSet(key.split(":")[0]!)) ||
      Object.keys(parsed.data.done).some((id) => serverOwned.has(id)) ||
      parsed.data.deeds.some(d => d.rewards?.some(id => serverOwned.has(id)))
    )
      throw new ApiError(403, "EVENT_NOT_YOURS", "这些事岛上会替你记下。");
    this.checkKnown(parsed.data);
    return this.db.transaction(async (c) => {
      const current = await this.lock(c, userId);
      if (!current.fresh)
        throw new ApiError(409, "ALREADY_STARTED", "云端已经有一份背包，没有覆盖它。");
      await writeJournal(c, userId, parsed.data);
      return parsed.data;
    });
  }

  async act(userId: string, body: unknown): Promise<InventoryState> {
    this.limit(userId);
    const parsed = inventoryActSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_ACTION", "这个记录动作无法识别。");
    const action = parsed.data.action;
    // Whether a study question was answered right is the server's to say
    // (StudyService.answer judges it and records it): the browser may not.
    if (action.op === "event" && isServerEvent(action.type))
      throw new ApiError(
        403,
        "EVENT_NOT_YOURS",
        isStudyEvent(action.type) ? "这件事由伙伴替你记下。" : "这件事岛上会替你记下。",
      );
    return this.db.transaction(async (c) => {
      await this.lock(c, userId);
      const prior = (
        await c.query(
          "SELECT result FROM inventory_ops WHERE user_id=$1 AND key=$2",
          [userId, parsed.data.idempotencyKey],
        )
      ).rows[0];
      if (prior) return prior.result as InventoryState;
      const journal = (
        await c.query("SELECT * FROM growth_journals WHERE user_id=$1", [userId])
      ).rows[0];
      const items = (
        await c.query(
          "SELECT item_id, quantity FROM inventory_items WHERE user_id=$1",
          [userId],
        )
      ).rows;
      const next = applyAction(journal ? compose(journal, items) : blank(), action);
      if (Object.keys(next.counts).length > 200)
        throw new ApiError(422, "TOO_MANY_EVENTS", "记录的事情已经太多了。");
      await writeJournal(c, userId, next);
      await c.query(
        "INSERT INTO inventory_ops(user_id,key,result) VALUES($1,$2,$3)",
        [userId, parsed.data.idempotencyKey, JSON.stringify(next)],
      );
      await c.query(
        `DELETE FROM inventory_ops WHERE user_id=$1 AND key NOT IN (
           SELECT key FROM inventory_ops WHERE user_id=$1 ORDER BY created_at DESC, key DESC LIMIT 20
         )`,
        [userId],
      );
      return next;
    });
  }

  /** Records one deed in the journal on the server's own authority, for
   *  deeds the browser is not trusted to report (a study question answered
   *  right). Inside a transaction the caller has begun, so the deed lands
   *  together with the record that earned it and neither can exist without
   *  the other. The caller must hold the journal's lock first
   *  (`await this.lockJournal(c, userId)`). */
  recordEventIn(c: PoolClient, userId: string, event: { type: string; detail?: string }) {
    return recordEvent(c, userId, event);
  }

  /** The journal's lock for a transaction about to read or write it. Held
   *  until that transaction ends. One lock for every writer: the browser's
   *  own deeds here, and the server's elsewhere (see `journal.ts`). */
  lockJournal(c: PoolClient, userId: string) {
    return lockJournal(c, userId);
  }

  private limit(userId: string) {
    if (!this.hits.allow(userId, 120, 60_000))
      throw new ApiError(429, "TOO_MANY_ACTIONS", "记事太快了，歇一会儿再试。");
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
      if (qty > cap) throw new ApiError(422, "STACK_FULL", "这一种已经装不下了。");
    }
  }

  /** The journal's lock, then whether the journal is still empty enough for
   *  the browser's own to be imported over it. */
  private async lock(c: PoolClient, userId: string): Promise<{ fresh: boolean }> {
    await this.lockJournal(c, userId);
    const journal = (
      await c.query("SELECT stars, counts, done FROM growth_journals WHERE user_id=$1", [
        userId,
      ])
    ).rows[0];
    const items = Number(
      (
        await c.query(
          "SELECT count(*) FROM inventory_items WHERE user_id=$1",
          [userId],
        )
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
}

function applyAction(state: InventoryState, action: InventoryAction): InventoryState {
  const current = toGrowth(state);
  if (action.op === "event") {
    const next = applyGrowthEvent(current, {
      type: action.type,
      detail: action.detail,
    }).state;
    return fromGrowth(next);
  }
  if (action.op === "collect") {
    const known = builtinItems().find((item) => item.id === action.itemId && item.kind === "forage");
    if (!known) throw new ApiError(404, "UNKNOWN_ITEM", "没有这个小东西。");
    const next = collectItem(current, action.itemId, known.name).state;
    if ((next.collected[action.itemId] ?? 0) > (known.stack ?? 1))
      throw new ApiError(422, "STACK_FULL", "这一种已经装不下了。");
    return fromGrowth(next);
  }
  const known = builtinItems().find((item) => item.id === action.itemId && item.kind === "unlock");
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
  async read(@Req() req: FastifyRequest) {
    const user = await this.auth.current(req);
    return this.inventory.read(user.id);
  }

  @Post("inventory/import")
  @HttpCode(200)
  async import(@Req() req: FastifyRequest, @Body() body: unknown) {
    const user = await this.auth.current(req);
    return this.inventory.import(user.id, body);
  }

  @Post("inventory/act")
  @HttpCode(200)
  async act(@Req() req: FastifyRequest, @Body() body: unknown) {
    const user = await this.auth.current(req);
    return this.inventory.act(user.id, body);
  }
}
