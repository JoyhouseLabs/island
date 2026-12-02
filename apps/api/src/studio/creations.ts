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
import { createHash } from "node:crypto";
import {
  creationBlueprintSchema,
  hasCreationInteractions,
  saveCreationSchema,
  type WorldSnapshot,
  type CreationDefinition,
} from "@island/contracts";
import type { PoolClient } from "@island/database";
import { Database } from "../core/database.js";
import { AuthService } from "../auth/auth.js";
import { ApiError } from "../core/errors.js";

const record = (r: any): CreationDefinition => ({
  id: r.id,
  version: r.version,
  blueprint: creationBlueprintSchema.parse(r.blueprint),
  updatedAt: new Date(r.updated_at).toISOString(),
});
/** Even whole-world imports must resolve to an owned immutable version. */
export async function verifyWorldCreations(
  c: PoolClient,
  user: string,
  world: WorldSnapshot,
) {
  if (!world.creations?.length) return;
  const rows = (
    await c.query(
      `SELECT d.id,v.version,v.blueprint FROM creation_definitions d
    JOIN creation_versions v ON v.definition_id=d.id
    JOIN jsonb_to_recordset($2::jsonb) AS wanted(id uuid, version integer) ON wanted.id=d.id AND wanted.version=v.version
    WHERE d.user_id=$1`,
      [
        user,
        JSON.stringify([
          ...new Map(
            world.creations.map((f) => [
              `${f.definitionId}:${f.definitionVersion}`,
              { id: f.definitionId, version: f.definitionVersion },
            ]),
          ).values(),
        ]),
      ],
    )
  ).rows;
  for (const f of world.creations) {
    const r = rows.find(
      (r) => r.id === f.definitionId && r.version === f.definitionVersion,
    );
    if (
      !r ||
      JSON.stringify(creationBlueprintSchema.parse(r.blueprint)) !==
        JSON.stringify(creationBlueprintSchema.parse(f.blueprint))
    )
      throw new ApiError(
        403,
        "CREATION_NOT_OWNED",
        "造物编号、版本或内容不匹配，请从自己的物品工坊重新摆放。",
      );
  }
}
@Injectable()
export class CreationsService {
  constructor(@Inject(Database) private db: Database) {}
  async read(user: string) {
    const rows = (
      await this.db.pool.query(
        `SELECT d.id,d.version,d.updated_at,v.blueprint FROM creation_definitions d
      JOIN creation_versions v ON v.definition_id=d.id AND v.version=d.version WHERE d.user_id=$1 ORDER BY d.updated_at DESC,d.id`,
        [user],
      )
    ).rows;
    return { items: rows.map(record) };
  }
  async save(user: string, body: unknown) {
    const parsed = saveCreationSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(
        400,
        "INVALID_CREATION",
        parsed.error.issues[0]?.message || "造物格式不正确。",
      );
    const p = parsed.data,
      hash = createHash("sha256").update(JSON.stringify(p)).digest("hex");
    return this.db.transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
        `creations:${user}`,
      ]);
      const prior = (
        await c.query(
          "SELECT * FROM creation_save_requests WHERE user_id=$1 AND key=$2",
          [user, p.idempotencyKey],
        )
      ).rows[0];
      if (prior) {
        if (prior.request_hash !== hash)
          throw new ApiError(
            409,
            "IDEMPOTENCY_MISMATCH",
            "保存请求编号已使用，请重新打开作品。 ",
          );
        const r = (
          await c.query(
            "SELECT definition_id AS id,version,blueprint,created_at AS updated_at FROM creation_versions WHERE definition_id=$1 AND version=$2",
            [prior.definition_id, prior.version],
          )
        ).rows[0];
        return record(r);
      }
      const existing = (
        await c.query("SELECT * FROM creation_definitions WHERE id=$1", [p.id])
      ).rows[0];
      if (existing && existing.user_id !== user)
        throw new ApiError(403, "CREATION_NOT_OWNED", "只能修改自己的造物。");
      if (!p.capabilities?.includes("creationInteractionsV1")) {
        const priorBlueprint = existing
          ? (await c.query(
              "SELECT blueprint FROM creation_versions WHERE definition_id=$1 AND version=$2",
              [p.id, existing.version],
            )).rows[0]?.blueprint
          : null;
        if (
          hasCreationInteractions(p.blueprint) ||
          (priorBlueprint && hasCreationInteractions(creationBlueprintSchema.parse(priorBlueprint)))
        )
          throw new ApiError(409, "CLIENT_UPGRADE_REQUIRED", "这件造物使用了交互能力，请更新客户端后再编辑。");
      }
      if ((existing?.version ?? 0) !== p.expectedVersion)
        throw new ApiError(
          409,
          "CREATION_VERSION_CONFLICT",
          "这件造物已有新版本。草稿已保留，可以另存为新造物。 ",
        );
      if (p.expectedVersion >= 100)
        throw new ApiError(
          422,
          "CREATION_VERSION_LIMIT",
          "已达到 100 个版本，请另存为新造物。 ",
        );
      if (!existing) {
        const count = Number(
          (
            await c.query(
              "SELECT count(*) FROM creation_definitions WHERE user_id=$1",
              [user],
            )
          ).rows[0].count,
        );
        if (count >= 50)
          throw new ApiError(
            422,
            "CREATION_CAPACITY",
            "工坊最多保存 50 件造物。 ",
          );
        await c.query(
          "INSERT INTO creation_definitions(id,user_id,version) VALUES($1,$2,1)",
          [p.id, user],
        );
      }
      const version = p.expectedVersion + 1;
      const r = (
        await c.query(
          "INSERT INTO creation_versions(definition_id,version,blueprint) VALUES($1,$2,$3) RETURNING definition_id AS id,version,blueprint,created_at AS updated_at",
          [p.id, version, p.blueprint],
        )
      ).rows[0];
      await c.query(
        "UPDATE creation_definitions SET version=$2,updated_at=$3 WHERE id=$1",
        [p.id, version, r.updated_at],
      );
      await c.query(
        "INSERT INTO creation_save_requests(user_id,key,request_hash,definition_id,version) VALUES($1,$2,$3,$4,$5)",
        [user, p.idempotencyKey, hash, p.id, version],
      );
      return record(r);
    });
  }
}
@Controller("creations")
export class CreationsController {
  constructor(
    @Inject(CreationsService) private creations: CreationsService,
    @Inject(AuthService) private auth: AuthService,
  ) {}
  @Get() async read(@Req() req: FastifyRequest) {
    return this.creations.read((await this.auth.current(req)).id);
  }
  @Post() @HttpCode(200) async save(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    return this.creations.save((await this.auth.current(req)).id, body);
  }
}
