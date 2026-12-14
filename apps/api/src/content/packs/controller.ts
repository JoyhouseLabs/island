import { LlmService, SlidingWindow } from "../../core/llm.js";
import { readWishDraft, wishRequest, wishPrompt } from "@island/contracts";
import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  Query,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { bindingChangeSchema, releaseChangeSchema } from "@island/contracts";
import { AuthService } from "../../auth/auth.js";
import { ApiError } from "../../core/errors.js";
import { requireFeature } from "../../core/features.js";
import { AdminService } from "../admin.js";
import { PackService } from "./service.js";

function download(reply: FastifyReply, bytes: Buffer) {
  return reply
    .header("Content-Disposition", 'attachment; filename="course.islandpack"')
    .type("application/octet-stream")
    .send(bytes);
}
const invalid = () =>
  new ApiError(400, "INVALID_INPUT", "请检查操作编号、版本和操作类型。");

@Controller("admin/packs")
export class PackAdminController {
  constructor(
    @Inject(PackService) private packs: PackService,
    @Inject(AdminService) private admin: AdminService,
    @Inject(LlmService) private llm: LlmService,
  ) {}
  private wishLimits = new SlidingWindow();
  private wishProvider() {
    if (process.env.ISLAND_WISH_ENABLED !== "true" || !this.llm.available)
      return null;
    const provider = this.llm.require();
    return (
      (provider.localText ? "本站本地文字模型" : "本站外部文字模型") +
      " · " +
      provider.model
    );
  }
  @Get("wish") async wishStatus(@Req() req: FastifyRequest) {
    await this.admin.requireAdmin(req);
    return { label: this.wishProvider() };
  }
  @Post("wish") async wish(@Req() req: FastifyRequest, @Body() body: unknown) {
    const user = await this.admin.requireAdmin(req);
    if (!this.wishProvider())
      throw new ApiError(503, "WISH_OFF", "本站未启用 AI 许愿。");
    const parsed = wishRequest.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "WISH_INPUT", "请填写 3 至 400 字的教学愿望。");
    if (!this.wishLimits.allow(user.id, 6, 60000))
      throw new ApiError(429, "WISH_RATE", "请稍后再生成。");
    try {
      return readWishDraft(
        await this.llm.completion(wishPrompt(parsed.data)),
        parsed.data.draft,
      );
    } catch {
      throw new ApiError(
        502,
        "WISH_FAILED",
        "模型未响应或草稿未通过检查。请改写愿望后重试，原地图保持不变。",
      );
    }
  }
  @Get() async list(@Req() req: FastifyRequest) {
    await this.admin.requireEditor(req);
    return this.packs.list();
  }
  @Get("market") async market(@Req() req: FastifyRequest) {
    await this.admin.requireAdmin(req);
    return this.packs.catalogs();
  }
  @Post("market/:source/snapshot") async snapshot(
    @Req() req: FastifyRequest,
    @Param("source") source: string,
  ) {
    await this.admin.requireAdmin(req);
    let bytes: Buffer | undefined;
    try {
      for await (const part of req.parts({
        limits: { files: 1, fields: 0, parts: 2, fileSize: 4194304 },
      })) {
        if (bytes || part.type !== "file" || part.fieldname !== "snapshot")
          throw invalid();
        bytes = await part.toBuffer();
        if (part.file.truncated) throw invalid();
      }
    } catch {
      throw invalid();
    }
    if (!bytes?.length) throw invalid();
    return this.packs.sync(source, bytes);
  }
  @Post("market/:source/refresh") async sync(
    @Req() req: FastifyRequest,
    @Param("source") source: string,
  ) {
    await this.admin.requireAdmin(req);
    return this.packs.sync(source);
  }
  @Post("market/:source/acquire/:hash") async acquire(
    @Req() req: FastifyRequest,
    @Param("source") source: string,
    @Param("hash") hash: string,
  ) {
    const user = await this.admin.requireAdmin(req);
    return this.packs.acquire(user.id, source, hash);
  }
  @Post("compose") async compose(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    const user = await this.admin.requireAdmin(req);
    return this.packs.compose(user.id, body);
  }
  @Get(":id/compare/:base") async compare(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Param("base") base: string,
  ) {
    await this.admin.requireEditor(req);
    return this.packs.compare(base, id);
  }
  @Post("import") async upload(@Req() req: FastifyRequest) {
    const user = await this.admin.requireAdmin(req);
    let bytes: Buffer | undefined;
    try {
      for await (const part of req.parts({
        limits: { files: 1, fields: 0, parts: 2, fileSize: 8 * 1024 * 1024 },
      })) {
        if (
          part.type !== "file" ||
          part.fieldname !== "pack" ||
          bytes ||
          !part.filename.endsWith(".islandpack")
        )
          throw invalid();
        bytes = await part.toBuffer();
        if (part.file.truncated) throw invalid();
      }
    } catch {
      throw new ApiError(
        400,
        "PACK_UPLOAD",
        "请选择一个不超过 8 MiB 的 .islandpack 文件。",
      );
    }
    if (!bytes) throw invalid();
    return this.packs.import(user.id, bytes);
  }
  @Post("design") async createWorld(
    @Req() req: FastifyRequest,
    @Body() body: { pack?: unknown; rightsConfirmed?: boolean },
  ) {
    const user = await this.admin.requireAdmin(req);
    if (body?.rightsConfirmed !== true) throw invalid();
    return this.packs.design(user.id, null, body.pack);
  }
  @Get(":id/design") async design(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    await this.admin.requireAdmin(req);
    return (await this.packs.read(id)).pack;
  }
  @Post(":id/design") async saveDesign(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: { pack?: unknown; rightsConfirmed?: boolean },
  ) {
    const user = await this.admin.requireAdmin(req);
    if (body?.rightsConfirmed !== true) throw invalid();
    return this.packs.design(user.id, id, body.pack);
  }
  @Get(":id/preview") async preview(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    await this.admin.requireEditor(req);
    return (await this.packs.read(id)).preview;
  }
  @Get(":id/archive") async archive(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Res() reply: FastifyReply,
  ) {
    await this.admin.requireAdmin(req);
    return download(reply, (await this.packs.read(id)).bytes);
  }
  @Post("lessons/:id/export") async exportLesson(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
    @Res() reply: FastifyReply,
  ) {
    await this.admin.requireAdmin(req);
    return download(reply, await this.packs.exportLesson(id, body));
  }
  @Post(":id/change") async change(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const user = await this.admin.requireAdmin(req);
    const change = releaseChangeSchema.safeParse(body);
    if (!change.success) throw invalid();
    return this.packs.change(user.id, id, change.data);
  }
}

@Controller("learning/packs")
export class PackController {
  constructor(
    @Inject(PackService) private packs: PackService,
    @Inject(AuthService) private auth: AuthService,
  ) {}
  private async user(req: FastifyRequest) {
    requireFeature("learning");
    const user = await this.auth.current(req);
    if (user.provider === "guest")
      throw new ApiError(403, "FORBIDDEN", "登录后才能添加课程。");
    return user.id;
  }
  @Header("Cache-Control", "private, no-store")
  @Get()
  async catalog(@Req() req: FastifyRequest) {
    return this.packs.offers(await this.user(req));
  }
  @Header("Cache-Control", "private, no-store")
  @Get(":id/places/:place")
  async place(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Param("place") place: string,
    @Query("surfaces") surfaces?: string,
  ) {
    return this.packs.place(await this.user(req), id, place, surfaces === "1");
  }
  @Post(":id/claim") async claim(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
  ) {
    return this.packs.claim(await this.user(req), id);
  }
  @Post(":id/change") async change(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const user = await this.user(req);
    const change = bindingChangeSchema.safeParse(body);
    if (!change.success) throw invalid();
    return this.packs.change(user, id, change.data);
  }
}
