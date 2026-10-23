import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { visitPublishedPlaceSchema } from "@island/contracts";
import { AuthService } from "../auth.js";
import { ContentService } from "../content.js";
import { InventoryService } from "../inventory.js";
import { ApiError } from "../errors.js";
@Controller("physics/activities")
export class PhysicsActivitiesController {
  constructor(
    @Inject(AuthService) private auth: AuthService,
    @Inject(ContentService) private content: ContentService,
    @Inject(InventoryService) private inventory: InventoryService,
  ) {}
  @Post("places/:id")
  @HttpCode(200)
  async visitPlace(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    if (!this.auth.config.physicsEnabled)
      throw new ApiError(404, "NOT_FOUND", "新家园尚未开放");
    const user = await this.auth.current(req),
      request = visitPublishedPlaceSchema.safeParse(input);
    if (!request.success)
      throw new ApiError(400, "INVALID_ACTION", "请从家园重新打开小天地");
    if (request.data.accountId !== user.id)
      throw new ApiError(
        409,
        "ACCOUNT_CHANGED",
        "账号已切换，请重新打开小天地",
      );
    const place = (await this.content.placesFor(user.id)).find(
      (p) => p.id === id,
    );
    if (!place)
      throw new ApiError(
        404,
        "PLACE_NOT_INSTALLED",
        "这处小天地尚未安装到你的账号，或已停止发布。",
      );
    await this.inventory.record(user.id, `place:${place.id}`, {
      type: "scene.visited",
      detail: place.id,
    });
    return { place };
  }
}
