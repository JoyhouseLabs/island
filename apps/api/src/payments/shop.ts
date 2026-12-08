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
import { randomUUID } from "node:crypto";
import {
  furnitureCatalog,
  shopPurchaseSchema,
  type ShopState,
  type WorldSnapshot,
} from "@island/contracts";
import type { PoolClient } from "@island/database";
import { Database } from "../core/database.js";
import { AuthService } from "../auth/auth.js";
import { ApiError } from "../core/errors.js";
import { availableCredits } from "./voice-holds.js";

export async function lockShop(c: PoolClient, user: string) {
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
    `shop:${user}`,
  ]);
}
/** Called inside the same transaction as the world checkpoint. All ownership
 * mutations serialize by account, including simultaneous saves to two islands. */
export async function syncShopFurniture(
  c: PoolClient,
  user: string,
  world: string,
  before: WorldSnapshot,
  after: WorldSnapshot,
) {
  if (!before.furniture?.length && !after.furniture?.length) return;
  await lockShop(c, user);
  const rows = (
    await c.query(
      "SELECT id,item_id,world_id FROM shop_furniture WHERE user_id=$1",
      [user],
    )
  ).rows;
  const owned = new Map(rows.map((r) => [r.id, r]));
  for (const item of after.furniture ?? []) {
    const stock = owned.get(item.id);
    if (!stock || stock.item_id !== item.itemId)
      throw new ApiError(
        403,
        "ITEM_NOT_OWNED",
        "这件家具不在你的背包里，请先到岛屿小铺购买。",
      );
    if (stock.world_id && stock.world_id !== world)
      throw new ApiError(
        422,
        "FURNITURE_IN_USE",
        "这件家具已摆在另一座岛，请先在那里收起并保存。",
      );
  }
  await c.query(
    "UPDATE shop_furniture SET world_id=NULL WHERE user_id=$1 AND world_id=$2",
    [user, world],
  );
  const ids = (after.furniture ?? []).map((f) => f.id);
  if (ids.length)
    await c.query(
      "UPDATE shop_furniture SET world_id=$2 WHERE user_id=$1 AND id=ANY($3::uuid[])",
      [user, world, ids],
    );
}
@Injectable()
export class ShopService {
  constructor(@Inject(Database) private db: Database) {}
  private async start(c: PoolClient, user: string) {
    await lockShop(c, user);
    await c.query(
      "INSERT INTO credit_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",
      [user],
    );
  }
  private async state(c: PoolClient, user: string): Promise<ShopState> {
    const balance = await availableCredits(c, user);
    const items = (
      await c.query(
        'SELECT id,item_id AS "itemId",world_id AS "worldId" FROM shop_furniture WHERE user_id=$1 ORDER BY created_at,id',
        [user],
      )
    ).rows;
    return { credits: balance, items };
  }
  async read(user: string) {
    return this.db.transaction(async (c) => {
      await this.start(c, user);
      return this.state(c, user);
    });
  }
  async buy(user: string, body: unknown) {
    const parsed = shopPurchaseSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(
        400,
        "INVALID_PURCHASE",
        "请选择店里的家具，购买请求格式不正确。",
      );
    const p = parsed.data;
    const item = furnitureCatalog.find((i) => i.id === p.itemId)!;
    return this.db.transaction(async (c) => {
      await this.start(c, user);
      const prior = (
        await c.query(
          "SELECT item_id,instance_id FROM credit_purchases WHERE user_id=$1 AND key=$2",
          [user, p.idempotencyKey],
        )
      ).rows[0];
      if (prior) {
        if (prior.item_id !== p.itemId)
          throw new ApiError(
            409,
            "IDEMPOTENCY_MISMATCH",
            "这次购买编号已经用于另一件商品。",
          );
        return {
          state: await this.state(c, user),
          instanceId: prior.instance_id,
        };
      }
      const count = Number(
        (
          await c.query(
            "SELECT count(*) FROM shop_furniture WHERE user_id=$1",
            [user],
          )
        ).rows[0].count,
      );
      if (count >= 500)
        throw new ApiError(
          422,
          "SHOP_CAPACITY",
          "家具背包最多收藏 500 件，先布置已有家具吧。",
        );
      if (await availableCredits(c, user) < item.price)
        throw new ApiError(422, "NOT_ENOUGH_CREDITS", "可用 Credit 不足，请先查看积分余额。");
      const debit = await c.query(
        "UPDATE credit_wallets SET credits=credits-$2 WHERE user_id=$1 AND credits >= $2 RETURNING credits",
        [user, item.price],
      );
      if (!debit.rowCount)
        throw new ApiError(
          422,
          "NOT_ENOUGH_CREDITS",
          "Credit 积分不足，请先充值再购买。",
        );
      const instanceId = randomUUID(),
        orderId = randomUUID();
      const balance = debit.rows[0].credits;
      await c.query(
        "INSERT INTO shop_furniture(id,user_id,item_id) VALUES($1,$2,$3)",
        [instanceId, user, item.id],
      );
      await c.query(
        "INSERT INTO credit_purchases(id,user_id,key,item_id,item_name,instance_id,price,balance_after) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          orderId,
          user,
          p.idempotencyKey,
          item.id,
          item.name,
          instanceId,
          item.price,
          balance,
        ],
      );
      await c.query(
        "INSERT INTO credit_ledger(id,user_id,kind,reference,delta,balance_after,description) VALUES($1,$2,'purchase',$3,$4,$5,$6)",
        [
          randomUUID(),
          user,
          orderId,
          -item.price,
          balance,
          `购买 ${item.name}`,
        ],
      );
      return { state: await this.state(c, user), instanceId };
    });
  }
}
@Controller("shop")
export class ShopController {
  constructor(
    @Inject(ShopService) private shop: ShopService,
    @Inject(AuthService) private auth: AuthService,
  ) {}
  @Get("catalog") catalog() {
    return { items: furnitureCatalog };
  }
  @Get() async read(@Req() req: FastifyRequest) {
    return this.shop.read((await this.auth.current(req)).id);
  }
  @Post("purchase")
  @HttpCode(200)
  async buy(@Req() req: FastifyRequest, @Body() body: unknown) {
    return this.shop.buy((await this.auth.current(req)).id, body);
  }
}
