/**
 * The growth journal as it is stored: one row per account, written under one
 * lock. Plain functions over a transaction, so that whatever sees a deed —
 * the browser's own report, a study answer, a save that sets up a work —
 * records it where it happens. They depend on nothing in this folder, so the
 * world and reading services can use them without a cycle through the content
 * catalog.
 */
import type { PoolClient } from "@island/database";
import type { InventoryState } from "@island/contracts";
import {
  applyGrowthEvent,
  builtinItems,
  emptyGrowth,
  paidDeed,
  serverEvents,
  type Completion,
  type GrowthState,
  type PaidDeed,
} from "@island/world-core";
import { ApiError } from "../core/errors.js";

/** The most kinds of event one journal counts. */
export const EVENT_LIMIT = 200;

/** The journal's lock, for a transaction about to read or write it. Held
 *  until that transaction ends. One lock for every writer, so two writes —
 *  a reply to a question and a save from the same browser — take it in turn
 *  and never wait on each other. */
export async function lockJournal(c: PoolClient, userId: string) {
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
    `inventory:${userId}`,
  ]);
}

export async function readItems(c: PoolClient, userId: string) {
  return (
    await c.query("SELECT item_id, quantity FROM inventory_items WHERE user_id=$1", [userId])
  ).rows as { item_id: string; quantity: number }[];
}

/** Folds one event into the journal and stores it. Returns what the event
 *  completed, each with the rewards it granted. The caller holds the
 *  journal's lock, and is inside a transaction: a deed recorded on the
 *  server's own authority lands together with the record that earned it. */
export async function recordEvent(
  c: PoolClient,
  userId: string,
  event: { type: string; detail?: string },
): Promise<Completion[]> {
  const journal = (
    await c.query("SELECT * FROM growth_journals WHERE user_id=$1", [userId])
  ).rows[0];
  const { state, completed } = applyGrowthEvent(
    journal ? compose(journal, await readItems(c, userId)) : blank(),
    event,
  );
  if (Object.keys(state.counts).length > EVENT_LIMIT)
    throw new ApiError(422, "TOO_MANY_EVENTS", "记录的事情已经太多了。");
  await writeJournal(c, userId, fromGrowth(state));
  return completed;
}

/**
 * Records a fact the server has seen for itself — a creation standing on
 * the island, a book read to its last page — the first time only. Takes
 * the journal's lock itself, so it belongs after any lock the caller already
 * holds, never before. The caller's own work comes first: a journal already
 * full is left alone rather than failing a save or a page turn over a badge.
 * Returns what the fact completed, with what each granted, for the caller to
 * tell the browser; nothing after the first time.
 */
export async function recordSeen(
  c: PoolClient,
  userId: string,
  event: { type: string; detail?: string },
): Promise<PaidDeed[]> {
  await lockJournal(c, userId);
  const key = event.detail ? `${event.type}:${event.detail}` : event.type;
  const journal = (
    await c.query("SELECT counts FROM growth_journals WHERE user_id=$1", [userId])
  ).rows[0] as { counts: Record<string, number> | null } | undefined;
  if (journal?.counts?.[key]) return [];
  if (Object.keys(journal?.counts ?? {}).length >= EVENT_LIMIT) return [];
  return (await recordEvent(c, userId, event)).map(paidDeed);
}

export function blank(): InventoryState {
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

export function compose(
  journal: { stars: number; counts: Record<string, number>; done: Record<string, boolean>; deeds: InventoryState["deeds"] },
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

export function toGrowth(state: InventoryState): GrowthState {
  return {
    stars: state.stars,
    counts: state.counts,
    done: state.done,
    deeds: state.deeds,
    owned: state.owned,
    collected: state.collected,
  };
}

export function fromGrowth(state: GrowthState): InventoryState {
  const owned: InventoryState["owned"] = {};
  const collected: InventoryState["collected"] = {};
  for (const [id, yes] of Object.entries(state.owned)) if (yes) owned[id] = true;
  for (const [id, qty] of Object.entries(state.collected)) if (qty > 0) collected[id] = qty;
  return {
    stars: state.stars,
    counts: state.counts,
    done: state.done,
    deeds: state.deeds,
    owned,
    collected,
  };
}

export async function writeJournal(c: PoolClient, userId: string, state: InventoryState) {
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
    ...Object.entries(state.collected).map(([id, quantity]) => [id, quantity] as const),
    ...Object.keys(state.owned).map((id) => [id, 1] as const),
  ];
  for (const [itemId, quantity] of rows)
    await c.query(
      "INSERT INTO inventory_items(user_id,item_id,quantity) VALUES($1,$2,$3)",
      [userId, itemId, quantity],
    );
}
