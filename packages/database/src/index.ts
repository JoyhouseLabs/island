import {
  pgTable,
  foreignKey,
  index,
  check,
  bigserial,
  uuid,
  text,
  timestamp,
  jsonb,
  integer,
  bigint,
  boolean,
  unique,
  primaryKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
export { drizzle } from "drizzle-orm/node-postgres";
export { sql, eq, and, gt, desc } from "drizzle-orm";
export { default as pg } from "pg";
export type { PoolClient } from "pg";
export const users = pgTable("users", {
  id: uuid().primaryKey(),
  name: text().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
export const identities = pgTable(
  "auth_identities",
  {
    id: uuid().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    provider: text().notNull(),
    appId: text("app_id").notNull(),
    subject: text().notNull(),
  },
  (t) => [unique().on(t.provider, t.appId, t.subject)],
);
export const sessions = pgTable("sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  provider: text().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
export const worlds = pgTable("worlds", {
  id: uuid().primaryKey(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id),
  revision: integer().notNull(),
  snapshot: jsonb().notNull(),
  sharing: text().notNull().default("private"),
  shareToken: text("share_token"),
  sharePlant: boolean("share_plant").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
export const leases = pgTable("world_leases", {
  worldId: uuid("world_id")
    .primaryKey()
    .references(() => worlds.id),
  deviceId: uuid("device_id").notNull(),
  token: bigint({ mode: "number" }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
export const worldScenes = pgTable(
  "world_scenes",
  {
    parentId: uuid("parent_id")
      .notNull()
      .references(() => worlds.id),
    sceneKey: text("scene_key").notNull(),
    worldId: uuid("world_id")
      .notNull()
      .unique()
      .references(() => worlds.id),
  },
  (t) => [primaryKey({ columns: [t.parentId, t.sceneKey] })],
);
export const growthJournals = pgTable("growth_journals", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id),
  stars: integer().notNull().default(0),
  counts: jsonb().notNull().default({}),
  done: jsonb().notNull().default({}),
  deeds: jsonb().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
export const inventoryItems = pgTable(
  "inventory_items",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    itemId: text("item_id").notNull(),
    quantity: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.itemId] })],
);
export const islandInstalls = pgTable(
  "island_installs",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    itemId: text("item_id").notNull(),
    version: integer().notNull(),
    installedAt: timestamp("installed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.itemId] })],
);
export const inventoryOps = pgTable(
  "inventory_ops",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    key: uuid().notNull(),
    result: jsonb().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

// Room-authored text is independent of reading notes and layout revisions.
export const sceneContentState = pgTable("scene_content_state", {
  sceneWorldId: uuid("scene_world_id")
    .primaryKey()
    .references(() => worlds.id),
  contentRevision: integer("content_revision").notNull().default(0),
});
export const sceneCollections = pgTable(
  "scene_collections",
  {
    id: uuid().primaryKey(),
    sceneWorldId: uuid("scene_world_id")
      .notNull()
      .references(() => worlds.id),
    revision: integer().notNull().default(1),
  },
  (t) => [unique().on(t.id, t.sceneWorldId)],
);
export const sceneDocuments = pgTable(
  "scene_documents",
  {
    id: uuid().primaryKey(),
    sceneWorldId: uuid("scene_world_id")
      .notNull()
      .references(() => worlds.id),
    kind: text().notNull(),
    title: text().notNull(),
    revision: integer().notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    unique().on(t.id, t.sceneWorldId),
    index("scene_documents_page").on(t.sceneWorldId, t.createdAt, t.id),
    check("scene_documents_kind_check", sql`${t.kind} IN ('note','notebook')`),
  ],
);
export const sceneDocumentEntries = pgTable(
  "scene_document_entries",
  {
    id: uuid().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => sceneDocuments.id),
    position: integer().notNull(),
    text: text().notNull(),
    revision: integer().notNull().default(1),
  },
  (t) => [unique().on(t.documentId, t.position)],
);
export const sceneCollectionEntries = pgTable(
  "scene_collection_entries",
  {
    collectionId: uuid("collection_id").notNull(),
    documentId: uuid("document_id").primaryKey(),
    sceneWorldId: uuid("scene_world_id")
      .notNull()
      .references(() => worlds.id),
    position: integer().notNull(),
  },
  (t) => [
    unique().on(t.collectionId, t.position),
    foreignKey({
      columns: [t.collectionId, t.sceneWorldId],
      foreignColumns: [sceneCollections.id, sceneCollections.sceneWorldId],
    }),
    foreignKey({
      columns: [t.documentId, t.sceneWorldId],
      foreignColumns: [sceneDocuments.id, sceneDocuments.sceneWorldId],
    }),
  ],
);
export const sceneContentRevisions = pgTable(
  "scene_content_revisions",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    sceneWorldId: uuid("scene_world_id")
      .notNull()
      .references(() => worlds.id),
    contentRevision: integer("content_revision").notNull(),
    recordId: uuid("record_id").notNull(),
    beforeValue: jsonb("before_value"),
    command: jsonb().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("scene_content_history_page").on(t.sceneWorldId, t.recordId, t.id),
  ],
);
export const sceneContentOperations = pgTable(
  "scene_content_operations",
  {
    sceneWorldId: uuid("scene_world_id")
      .notNull()
      .references(() => worlds.id),
    key: uuid().notNull(),
    requestHash: text("request_hash").notNull(),
    result: jsonb().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.sceneWorldId, t.key] })],
);
export const worldOperationLog = pgTable(
  "world_operation_log",
  {
    worldId: uuid("world_id")
      .notNull()
      .references(() => worlds.id),
    revision: integer().notNull(),
    targets: jsonb().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.worldId, t.revision] })],
);
export const roomTransfers = pgTable("room_transfers", {
  id: uuid().primaryKey(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id),
  sceneWorldId: uuid("scene_world_id")
    .notNull()
    .references(() => worlds.id),
  kind: text().notNull(),
  bundle: jsonb().notNull(),
  result: jsonb(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
