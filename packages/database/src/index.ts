import {
  pgTable,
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
