import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import {
  collectAccountForageSchema,
  placeForageContextSchema,
  visitPublishedPlaceSchema,
} from "@island/contracts";
import { placeForageSpots } from "@island/world-core";
import { AuthService } from "../auth.js";
import { ContentService } from "../content.js";
import { InventoryService } from "../inventory.js";
import { ApiError } from "../errors.js";
import { requireFeature } from "../features.js";
import type { PlaceConfig } from "@island/contracts";

@Controller("physics/activities")
export class PhysicsActivitiesController {
  constructor(
    @Inject(AuthService) private auth: AuthService,
    @Inject(ContentService) private content: ContentService,
    @Inject(InventoryService) private inventory: InventoryService,
  ) {}
  private async installedPlace(
    req: FastifyRequest,
    id: string,
    accountId: unknown,
  ): Promise<PlaceConfig> {
    if (!this.auth.config.physicsEnabled)
      throw new ApiError(404, "NOT_FOUND", "新家园尚未开放");
    const user = await this.auth.current(req);
    if (accountId !== user.id)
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
    return place;
  }
  @Post("places/:id")
  @HttpCode(200)
  async visitPlace(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    const request = visitPublishedPlaceSchema.safeParse(input);
    if (!request.success)
      throw new ApiError(400, "INVALID_ACTION", "请从家园重新打开小天地");
    const place = await this.installedPlace(req, id, request.data.accountId);
    await this.inventory.record(request.data.accountId, `place:${place.id}`, {
      type: "scene.visited",
      detail: place.id,
    });
    return { place };
  }
  @Get("places/:id/forage")
  async forage(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Query() query: unknown,
  ) {
    const parsed = placeForageContextSchema.safeParse(query);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_ACTION", "请重新打开这处小天地");
    const place = await this.installedPlace(req, id, parsed.data.accountId);
    return this.inventory.forageAvailability(
      parsed.data.accountId,
      { kind: "place", id: place.id },
      placeForageSpots(place),
    );
  }
  @Post("places/:id/forage")
  @HttpCode(200)
  async collectForage(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Body() input: unknown,
  ) {
    const parsed = collectAccountForageSchema.safeParse(input);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_ACTION", "请重新打开这处小天地");
    const claim = parsed.data,
      place = await this.installedPlace(req, id, claim.accountId);
    return this.inventory.collectForage(
      claim.accountId,
      { kind: "place", id: place.id },
      claim.spotId,
      claim.claimId,
      async () => {
        // Personal roaming has no authoritative room: the spot catalog itself is
        // the server-side check, so only real spots of this exact place pay out.
        const spot = placeForageSpots(place).find((s) => s.id === claim.spotId);
        if (!spot)
          throw new ApiError(
            422,
            "FORAGE_OUT_OF_REACH",
            "这里没有这件小物件，请重新走进场景再拾取",
          );
        return spot;
      },
    );
  }
  @Get("places/:id/cards")
  async cards(
    @Req() req: FastifyRequest,
    @Param("id") id: string,
    @Query() query: unknown,
  ) {
    const parsed = placeForageContextSchema.safeParse(query);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_ACTION", "请重新打开图鉴");
    requireFeature("cards");
    const place = await this.installedPlace(req, id, parsed.data.accountId);
    return { cards: await this.content.cardsFor(parsed.data.accountId) };
  }
}
