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
  uniqueIndex,
  primaryKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
// Type reference only: the API talks to PostgreSQL through hand-written SQL
// (apps/api queries + packages/database/migrations/*.sql). These pgTable
// definitions document the schema shape for readers and are NOT kept in
// lock-step with migrations automatically — the .sql files are the source
// of truth for what actually exists in the database.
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

// Credit balances and immutable transaction records are independent of growth journals.
export const creditWallets = pgTable(
  "credit_wallets",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id),
    credits: integer().notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check("credit_wallet_balance", sql`${t.credits} BETWEEN 0 AND 100000000`),
  ],
);
export const shopFurniture = pgTable(
  "shop_furniture",
  {
    id: uuid().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    itemId: text("item_id").notNull(),
    worldId: uuid("world_id").references(() => worlds.id, {
      onDelete: "set null",
    }),
    physicsSceneId: uuid("physics_scene_id").references(() => physicsScenes.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("shop_furniture_owner").on(t.userId),
    index("shop_furniture_world").on(t.worldId),
  ],
);
export const creditPurchases = pgTable(
  "credit_purchases",
  {
    id: uuid().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    key: uuid().notNull(),
    itemId: text("item_id").notNull(),
    itemName: text("item_name").notNull(),
    instanceId: uuid("instance_id")
      .notNull()
      .references(() => shopFurniture.id),
    price: integer().notNull(),
    balanceAfter: integer("balance_after").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique().on(t.userId, t.key),
    check("credit_purchase_price", sql`${t.price}>0`),
    check("credit_purchase_balance", sql`${t.balanceAfter}>=0`),
  ],
);
export const creditRecharges = pgTable(
  "credit_recharges",
  {
    id: text().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    key: uuid().notNull(),
    packId: text("pack_id").notNull(),
    credits: integer().notNull(),
    amountFen: integer("amount_fen").notNull(),
    channel: text().notNull(),
    status: text().notNull().default("PENDING"),
    appid: text().notNull(),
    mchid: text().notNull(),
    clientIp: text("client_ip").notNull(),
    payUrl: text("pay_url"),
    apiVersion: text("api_version").notNull().default("v3"),
    payUrlExpiresAt: timestamp("pay_url_expires_at", { withTimezone: true }),
    transactionId: text("transaction_id").unique(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  },
  (t) => [
    unique().on(t.userId, t.key),
    index("credit_recharges_owner").on(t.userId, t.createdAt),
    check("credit_recharge_amount", sql`${t.credits}>0 AND ${t.amountFen}>0`),
  ],
);
export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: uuid().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    kind: text().notNull(),
    reference: text().notNull(),
    delta: integer().notNull(),
    balanceAfter: integer("balance_after").notNull(),
    description: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique().on(t.kind, t.reference),
    index("credit_ledger_owner").on(t.userId, t.createdAt, t.id),
    check("credit_ledger_amount", sql`${t.delta}<>0 AND ${t.balanceAfter}>=0`),
  ],
);
export const wechatPaymentEvents = pgTable("wechat_payment_events", {
  id: text().primaryKey(),
  rechargeId: text("recharge_id")
    .notNull()
    .references(() => creditRecharges.id),
  transactionId: text("transaction_id").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});


// Versioned pilot training; definitions and rubrics are frozen per enrollment.
export const trainingPlans = pgTable("training_plans", {
  id: uuid().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  programId: text("program_id").notNull(),
  programVersion: integer("program_version").notNull(),
  definition: jsonb().notNull(), preferences: jsonb().notNull(),
  revision: integer().notNull().default(1), paused: boolean().notNull().default(false),
  completedTasks: jsonb("completed_tasks").notNull().default([]),
  reviewAt: timestamp("review_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [unique().on(t.userId, t.programId, t.programVersion), index("training_plan_owner").on(t.userId, t.updatedAt), check("training_program_version", sql`${t.programVersion}>0`)]);
export const trainingAttempts = pgTable("training_attempts", {
  id: uuid().primaryKey(), planId: uuid("plan_id").notNull().references(() => trainingPlans.id, { onDelete: "cascade" }),
  taskId: text("task_id").notNull(), ordinal: integer().notNull(), mode: text().notNull(), definition: jsonb().notNull(),
  revision: integer().notNull().default(1), answer: jsonb().notNull().default({ choices: {}, explanation: "" }), hint: jsonb(),
  submissionId: uuid("submission_id").unique(), submissionPayload: jsonb("submission_payload"), assessment: jsonb(),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [unique().on(t.planId, t.taskId, t.ordinal), uniqueIndex("training_one_active_attempt").on(t.planId).where(sql`${t.submittedAt} IS NULL`), index("training_attempt_plan").on(t.planId, t.createdAt), check("training_ordinal", sql`${t.ordinal}>0`), check("training_mode", sql`${t.mode} IN ('baseline','practice','transfer','independent','review')`), check("training_submission_state", sql`(${t.submissionId} IS NULL) = (${t.submittedAt} IS NULL)`), check("training_assessment_state", sql`(${t.assessment} IS NULL) = (${t.submittedAt} IS NULL)`)]);

export const creationDefinitions = pgTable("creation_definitions", {
  id: uuid().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id),
  version: integer().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, t => [index("creation_definitions_owner").on(t.userId),check("creation_version_range",sql`${t.version} BETWEEN 1 AND 100`)]);
export const creationVersions = pgTable("creation_versions", {
  definitionId: uuid("definition_id").notNull().references(() => creationDefinitions.id),
  version: integer().notNull(),
  blueprint: jsonb().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, t => [primaryKey({columns:[t.definitionId,t.version]}),check("creation_revision_range",sql`${t.version} BETWEEN 1 AND 100`)]);
export const creationSaveRequests = pgTable("creation_save_requests", {
  userId: uuid("user_id").notNull().references(() => users.id),
  key: uuid().notNull(),
  requestHash: text("request_hash").notNull(),
  definitionId: uuid("definition_id").notNull(),
  version: integer().notNull(),
}, t => [primaryKey({columns:[t.userId,t.key]}),foreignKey({columns:[t.definitionId,t.version],foreignColumns:[creationVersions.definitionId,creationVersions.version]})]);

export const physicsWorlds = pgTable("physics_worlds", {
  id: uuid().primaryKey(), ownerId: uuid("owner_id").notNull().references(() => users.id),
  name: text().notNull(), sharing: text().notNull().default("private"), shareToken: text("share_token"),
  interactive: boolean().notNull().default(false), accessRevision: integer("access_revision").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("physics_worlds_owner").on(t.ownerId, t.createdAt)]);
export const physicsScenes = pgTable("physics_scenes", {
  id: uuid().primaryKey(), worldId: uuid("world_id").notNull().references(() => physicsWorlds.id, { onDelete: "cascade" }),
  sceneKey: text("scene_key").notNull(), layout: jsonb().notNull(), layoutRevision: integer("layout_revision").notNull().default(1),
  checkpoint: jsonb(), checkpointRevision: integer("checkpoint_revision").notNull().default(0),
  authorityEpoch: uuid("authority_epoch"), savedAt: timestamp("saved_at", { withTimezone: true }),
}, t => [unique().on(t.worldId, t.sceneKey)]);

export const physicsLayoutEdits = pgTable(
  "physics_layout_edits",
  {
    sceneId: uuid("scene_id")
      .notNull()
      .references(() => physicsScenes.id, { onDelete: "cascade" }),
    commandId: uuid("command_id").notNull(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    fingerprint: text("fingerprint").notNull(),
    layoutRevision: integer("layout_revision").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.sceneId, table.commandId] })],
);

export const physicsCreations = pgTable("physics_creations", {
 id: uuid("id").primaryKey(), userId: uuid("user_id").notNull().references(()=>users.id), version:integer("version").notNull(),updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
});
export const physicsCreationVersions = pgTable("physics_creation_versions", {
 definitionId:uuid("definition_id").notNull().references(()=>physicsCreations.id),version:integer("version").notNull(),definition:jsonb("definition").notNull(),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[primaryKey({columns:[t.definitionId,t.version]})]);
export const physicsCreationSaves = pgTable("physics_creation_saves", {
 userId:uuid("user_id").notNull().references(()=>users.id),key:uuid("key").notNull(),fingerprint:text("fingerprint").notNull(),definitionId:uuid("definition_id").notNull(),version:integer("version").notNull(),
},t=>[primaryKey({columns:[t.userId,t.key]})]);

export const physicsTexts = pgTable("physics_texts", {
 id:uuid("id").primaryKey(),userId:uuid("user_id").notNull().references(()=>users.id),version:integer("version").notNull(),updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
});
export const physicsTextVersions = pgTable("physics_text_versions", {
 documentId:uuid("document_id").notNull().references(()=>physicsTexts.id),version:integer("version").notNull(),title:text("title").notNull(),text:text("text").notNull(),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[primaryKey({columns:[t.documentId,t.version]})]);
export const physicsTextSaves = pgTable("physics_text_saves", {
 userId:uuid("user_id").notNull().references(()=>users.id),key:uuid("key").notNull(),fingerprint:text("fingerprint").notNull(),documentId:uuid("document_id").notNull(),version:integer("version").notNull(),
},t=>[primaryKey({columns:[t.userId,t.key]}),foreignKey({columns:[t.documentId,t.version],foreignColumns:[physicsTextVersions.documentId,physicsTextVersions.version]})]);

export const physicsImports = pgTable("physics_imports", {
 sceneId:uuid("scene_id").notNull().references(()=>physicsScenes.id,{onDelete:"cascade"}),commandId:uuid("command_id").notNull(),actorId:uuid("actor_id").notNull().references(()=>users.id),fingerprint:text("fingerprint").notNull(),layoutRevision:integer("layout_revision").notNull(),result:jsonb("result").notNull(),backup:jsonb("backup"),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[primaryKey({columns:[t.sceneId,t.commandId]})]);
