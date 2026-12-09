import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  Post,
  Put,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import {
  adultPracticeDraftSchema,
  adultPracticeSchema,
} from "@island/contracts";
import { AdminService } from "./admin.js";
import { Database } from "../core/database.js";
import { ApiError } from "../core/errors.js";

const conflict = () =>
  new ApiError(
    409,
    "PRACTICE_CONFLICT",
    "内容已变更或编号已被使用，请返回列表重新打开。",
  );
function revision(body: unknown): string | null {
  if (body && typeof body === "object" && "expectedRevision" in body) {
    const rev = body.expectedRevision;
    if (
      rev === null ||
      (typeof rev === "string" && rev.length > 0 && rev.length <= 80)
    )
      return rev;
  }
  throw new ApiError(400, "INVALID_REVISION", "缺少草稿版本，请重新打开。");
}

@Controller()
export class AdultPracticeController {
  constructor(
    @Inject(Database) private db: Database,
    @Inject(AdminService) private admin: AdminService,
  ) {}

  @Header("Cache-Control", "no-store")
  @Get("content/adult-practices")
  async publishedPractices() {
    const { rows } = await this.db.pool.query(
      `SELECT v.definition FROM content_items i
       JOIN content_versions v ON v.item_id=i.id AND v.version=i.latest_version
       WHERE i.kind='adult-practice' AND i.status='published'
       ORDER BY (v.definition->>'sortOrder')::int, i.id`,
    );
    return rows.map((row) => row.definition);
  }

  @Get("admin/adult-practices") async list(@Req() req: FastifyRequest) {
    await this.admin.requireEditor(req);
    return this.admin.list("adult-practice");
  }

  @Put("admin/adult-practices/:id") async save(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    await this.admin.requireEditor(req);
    return this.write(id, body, false);
  }

  @Post("admin/adult-practices/:id/publish") async publish(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    await this.admin.requireAdmin(req);
    return this.write(id, body, true);
  }

  @Post("admin/adult-practices/:id/retire") async retire(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    await this.admin.requireAdmin(req);
    const { rows } = await this.db.pool.query(
      `UPDATE content_items SET status='retired', updated_at=clock_timestamp()
       WHERE id=$1 AND kind='adult-practice' AND updated_at::text=$2 RETURNING updated_at::text AS revision`,
      [id, revision(body)],
    );
    if (!rows.length) throw conflict();
    return rows[0];
  }

  private async write(id: string, body: unknown, publish: boolean) {
    const expected = revision(body);
    const definition =
      body && typeof body === "object" && "definition" in body
        ? body.definition
        : null;
    const parsed = (
      publish ? adultPracticeSchema : adultPracticeDraftSchema
    ).safeParse(definition);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw new ApiError(
        400,
        "INVALID_PRACTICE",
        `内容校验未通过：${issue.path.join(".")} ${issue.message}`,
      );
    }
    if (parsed.data.id !== id)
      throw new ApiError(400, "ID_MISMATCH", "内容编号与地址不一致。");
    const data = JSON.stringify(parsed.data);
    return this.db.transaction(async (client) => {
      const saved =
        expected === null
          ? await client.query(
              `INSERT INTO content_items(id,kind,definition) VALUES($1,'adult-practice',$2)
             ON CONFLICT DO NOTHING RETURNING latest_version`,
              [id, data],
            )
          : await client.query(
              `UPDATE content_items SET definition=$2,updated_at=clock_timestamp()
             WHERE id=$1 AND kind='adult-practice' AND updated_at::text=$3 RETURNING latest_version`,
              [id, data, expected],
            );
      if (!saved.rowCount) throw conflict();
      if (publish) {
        const version = saved.rows[0].latest_version + 1;
        await client.query(
          "INSERT INTO content_versions(item_id,version,definition) VALUES($1,$2,$3)",
          [id, version, data],
        );
        await client.query(
          "UPDATE content_items SET latest_version=$2,status='published' WHERE id=$1",
          [id, version],
        );
      }
      const { rows } = await client.query(
        "SELECT status,latest_version,updated_at::text AS revision FROM content_items WHERE id=$1",
        [id],
      );
      return rows[0];
    });
  }
}
