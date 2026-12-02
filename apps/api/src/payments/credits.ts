import {
  parseWechatXml,
  verifyWechatV2,
  normalizeWechatV2,
} from "./wechat-pay-v2.js";
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  Query,
  Req,
  Res,
  type RawBodyRequest,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import {
  createRechargeSchema,
  type RechargeOrder,
  type ShopHistory,
} from "@island/contracts";
import { Database } from "../core/database.js";
import { AuthService } from "../auth/auth.js";
import { AdminService } from "../content/admin.js";
import { ApiError, uuid } from "../core/errors.js";
import { lockShop } from "./shop.js";
import {
  WechatPay,
  WechatResponseError,
  decryptWechat,
  verifyWechat,
} from "./wechat-pay.js";

function order(row: any): RechargeOrder {
  return {
    id: row.id,
    credits: row.credits,
    amountFen: row.amount_fen,
    channel: row.channel,
    status: row.status,
    payUrl:
      row.status === "PENDING" &&
      new Date(row.expires_at).getTime() > Date.now() &&
      (!row.pay_url_expires_at ||
        new Date(row.pay_url_expires_at).getTime() > Date.now())
        ? row.pay_url
        : null,
    expiresAt: new Date(row.expires_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
    paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null,
    transactionId: row.transaction_id ?? null,
  };
}
export function historyPage(value: unknown) {
  if (value === undefined) return 0;
  if (typeof value !== "string" || !/^\d{1,5}$/.test(value))
    throw new ApiError(400, "INVALID_PAGE", "记录页码无效。");
  return Number(value);
}
@Injectable()
export class CreditsService {
  constructor(
    @Inject(Database) private db: Database,
    @Inject(WechatPay) private pay: WechatPay,
  ) {}
  async history(user: string, page: number): Promise<ShopHistory> {
    const offset = page * 20;
    const [p, l, r] = await Promise.all([
      this.db.pool.query(
        'SELECT id,item_id AS "itemId",item_name AS "itemName",instance_id AS "instanceId",price,balance_after AS "balanceAfter",created_at AS "createdAt" FROM credit_purchases WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 21 OFFSET $2',
        [user, offset],
      ),
      this.db.pool.query(
        'SELECT id,kind,reference,delta,balance_after AS "balanceAfter",description,created_at AS "createdAt" FROM credit_ledger WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 21 OFFSET $2',
        [user, offset],
      ),
      this.db.pool.query(
        "SELECT * FROM credit_recharges WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 21 OFFSET $2",
        [user, offset],
      ),
    ]);
    return {
      purchases: p.rows.slice(0, 20),
      ledger: l.rows.slice(0, 20),
      recharges: r.rows.slice(0, 20).map(order),
      page,
      hasMore: [p, l, r].some((r) => r.rows.length > 20),
    };
  }
  async create(user: string, body: unknown, ip: string) {
    const c = this.pay.settings;
    const parsed = createRechargeSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_RECHARGE", "请选择有效的充值档位。");
    const p = parsed.data,
      pack = c.packs.find((pack) => pack.id === p.packId);
    if (p.channel === "h5" && !c.h5)
      throw new ApiError(422, "H5_UNAVAILABLE", "当前提供微信扫码充值。");
    const row = await this.db.transaction(async (client) => {
      await lockShop(client, user);
      const prior = (
        await client.query(
          "SELECT * FROM credit_recharges WHERE user_id=$1 AND key=$2",
          [user, p.idempotencyKey],
        )
      ).rows[0];
      if (prior) {
        if (prior.pack_id !== p.packId || prior.channel !== p.channel)
          throw new ApiError(
            409,
            "IDEMPOTENCY_MISMATCH",
            "该充值编号已用于其他订单。",
          );
        return prior;
      }
      if (!pack)
        throw new ApiError(400, "UNKNOWN_PACK", "这个充值档位暂未开放。");
      const count = Number(
        (
          await client.query(
            "SELECT count(*) FROM credit_recharges WHERE user_id=$1 AND created_at > now()-interval '1 hour'",
            [user],
          )
        ).rows[0].count,
      );
      if (count >= 10)
        throw new ApiError(
          429,
          "TOO_MANY_RECHARGES",
          "充值订单创建过于频繁，请先查看已有订单。",
        );
      await client.query(
        "INSERT INTO credit_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING",
        [user],
      );
      const balance = (
        await client.query(
          "SELECT credits FROM credit_wallets WHERE user_id=$1",
          [user],
        )
      ).rows[0].credits;
      const pending = Number(
        (
          await client.query(
            "SELECT COALESCE(sum(credits),0) AS n FROM credit_recharges WHERE user_id=$1 AND status='PENDING'",
            [user],
          )
        ).rows[0].n,
      );
      if (balance + pending + pack.credits > 100000000)
        throw new ApiError(
          422,
          "CREDIT_LIMIT",
          "积分余额和待确认充值已达上限，请先处理已有订单。",
        );
      const id = "IC" + randomUUID().replaceAll("-", "").slice(0, 30);
      return (
        await client.query(
          `INSERT INTO credit_recharges(id,user_id,key,pack_id,credits,amount_fen,channel,appid,mchid,client_ip,api_version,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()+interval '30 minutes') RETURNING *`,
          [
            id,
            user,
            p.idempotencyKey,
            p.packId,
            pack.credits,
            pack.amountFen,
            p.channel,
            c.appId,
            c.mchId,
            ip,
            c.version ?? "v3",
          ],
        )
      ).rows[0];
    });
    if (
      row.status !== "PENDING" ||
      new Date(row.expires_at).getTime() <= Date.now()
    )
      return order(row);
    if (
      row.pay_url &&
      (!row.pay_url_expires_at ||
        new Date(row.pay_url_expires_at).getTime() > Date.now())
    )
      return order(row);
    if (
      row.appid !== c.appId ||
      row.mchid !== c.mchId ||
      row.api_version !== (c.version ?? "v3")
    )
      throw new ApiError(
        409,
        "MERCHANT_CHANGED",
        "充值商户配置已改变，请联系管理员处理原订单。",
      );
    const payload = {
      appid: row.appid,
      mchid: row.mchid,
      description: `心灵家园 ${row.credits} Credit 积分充值`,
      out_trade_no: row.id,
      notify_url: c.notifyUrl,
      time_expire: new Date(row.expires_at)
        .toISOString()
        .replace(/\.\d{3}Z$/, "+00:00"),
      amount: { total: row.amount_fen, currency: "CNY" },
      ...(row.channel === "h5"
        ? {
            scene_info: {
              payer_client_ip: row.client_ip,
              h5_info: { type: "Wap" },
            },
          }
        : {}),
    };
    try {
      const result = await this.pay.prepay(row.channel, payload, row.client_ip);
      const url = row.channel === "native" ? result.code_url : result.h5_url;
      if (
        typeof url !== "string" ||
        url.length > 2048 ||
        (row.channel === "native"
          ? !/^weixin:\/\/wxpay\/(bizpayurl\?|s\/)/.test(url)
          : !validH5(url))
      )
        throw new Error("Invalid payment URL");
      const updated = (
        await this.db.pool.query(
          "UPDATE credit_recharges SET pay_url=$2,pay_url_expires_at=LEAST(expires_at,now()+$3::interval) WHERE id=$1 RETURNING *",
          [row.id, url, row.channel === "h5" ? "5 minutes" : "30 minutes"],
        )
      ).rows[0];
      return order(updated);
    } catch (e) {
      if (e instanceof WechatResponseError && e.code === "ORDERPAID")
        return this.check(user, row.id);
      throw new ApiError(
        502,
        "PAYMENT_UNAVAILABLE",
        "微信充值单暂未确认，请重试原订单或在记录中查询。",
      );
    }
  }
  async resume(user: string, id: string) {
    const row = (
      await this.db.pool.query(
        "SELECT * FROM credit_recharges WHERE user_id=$1 AND id=$2",
        [user, id],
      )
    ).rows[0];
    if (!row)
      throw new ApiError(404, "ORDER_NOT_FOUND", "找不到这笔充值订单。");
    return this.create(
      user,
      { packId: row.pack_id, channel: row.channel, idempotencyKey: row.key },
      row.client_ip,
    );
  }
  /** Credit only verified SUCCESS, with account, merchant, currency and exact
   * original amount checked before the wallet/ledger/order transaction commits. */
  async settle(data: any, eventId?: string) {
    if (
      typeof data?.out_trade_no !== "string" ||
      typeof data?.transaction_id !== "string" ||
      !/^\d{10,64}$/.test(data.transaction_id) ||
      data.trade_state !== "SUCCESS" ||
      !Number.isFinite(Date.parse(data.success_time))
    )
      throw new ApiError(400, "INVALID_PAYMENT", "支付结果不完整。");
    const found = (
      await this.db.pool.query(
        "SELECT user_id FROM credit_recharges WHERE id=$1",
        [data.out_trade_no],
      )
    ).rows[0];
    if (!found) throw new ApiError(404, "ORDER_NOT_FOUND", "充值订单不存在。");
    return this.db.transaction(async (client) => {
      await lockShop(client, found.user_id);
      const row = (
        await client.query(
          "SELECT * FROM credit_recharges WHERE id=$1 FOR UPDATE",
          [data.out_trade_no],
        )
      ).rows[0];
      if (
        row.appid !== data.appid ||
        row.mchid !== data.mchid ||
        data.amount?.currency !== "CNY" ||
        data.amount?.total !== row.amount_fen ||
        data.trade_type !== row.channel.toUpperCase()
      )
        throw new ApiError(
          400,
          "PAYMENT_MISMATCH",
          "支付商户、金额或渠道与充值订单不一致。",
        );
      if (row.transaction_id && row.transaction_id !== data.transaction_id)
        throw new ApiError(
          409,
          "PAYMENT_MISMATCH",
          "支付交易号与已有记录不一致。",
        );
      if (row.status !== "PAID") {
        const wallet = (
          await client.query(
            "UPDATE credit_wallets SET credits=credits+$2 WHERE user_id=$1 AND credits+$2<=100000000 RETURNING credits",
            [row.user_id, row.credits],
          )
        ).rows[0];
        if (!wallet)
          throw new ApiError(
            409,
            "CREDIT_LIMIT",
            "积分入账需要人工核查，请保留充值订单号。",
          );
        await client.query(
          "INSERT INTO credit_ledger(id,user_id,kind,reference,delta,balance_after,description) VALUES($1,$2,'recharge',$3,$4,$5,$6)",
          [
            randomUUID(),
            row.user_id,
            row.id,
            row.credits,
            wallet.credits,
            `微信充值 ${row.credits} Credit`,
          ],
        );
        await client.query(
          "UPDATE credit_recharges SET status='PAID',transaction_id=$2,paid_at=$3 WHERE id=$1",
          [row.id, data.transaction_id, data.success_time],
        );
      }
      if (eventId) {
        const existing = (
          await client.query(
            "SELECT recharge_id,transaction_id FROM wechat_payment_events WHERE id=$1",
            [eventId],
          )
        ).rows[0];
        if (
          existing &&
          (existing.recharge_id !== row.id ||
            existing.transaction_id !== data.transaction_id)
        )
          throw new ApiError(409, "PAYMENT_MISMATCH", "通知编号对应不同交易。");
        await client.query(
          "INSERT INTO wechat_payment_events(id,recharge_id,transaction_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
          [eventId, row.id, data.transaction_id],
        );
      }
    });
  }
  async check(user: string, id: string) {
    if (!/^IC[a-f0-9]{30}$/.test(id))
      throw new ApiError(400, "INVALID_ORDER", "充值订单号无效。");
    const row = (
      await this.db.pool.query(
        "SELECT * FROM credit_recharges WHERE user_id=$1 AND id=$2",
        [user, id],
      )
    ).rows[0];
    if (!row)
      throw new ApiError(404, "ORDER_NOT_FOUND", "找不到这笔充值订单。");
    if (row.status !== "PENDING") return order(row);
    const c = this.pay.settings;
    if (
      row.mchid !== c.mchId ||
      row.appid !== c.appId ||
      row.api_version !== (c.version ?? "v3")
    )
      throw new ApiError(409, "MERCHANT_CHANGED", "请联系管理员核查这笔充值。");
    const gate = await this.db.pool.query(
      "UPDATE credit_recharges SET last_checked_at=now() WHERE id=$1 AND (last_checked_at IS NULL OR last_checked_at < now()-interval '5 seconds') RETURNING id",
      [id],
    );
    if (!gate.rowCount) return order(row);
    try {
      const data = await this.pay.queryOrder(id);
      if (
        data.out_trade_no !== id ||
        data.mchid !== row.mchid ||
        data.appid !== row.appid
      )
        throw new Error("Mismatched order");
      if (data.trade_state === "SUCCESS") await this.settle(data);
      else if (["CLOSED", "REVOKED", "PAYERROR"].includes(data.trade_state))
        await this.db.pool.query(
          "UPDATE credit_recharges SET status='CLOSED' WHERE id=$1 AND status='PENDING'",
          [id],
        );
      else if (
        data.trade_state === "NOTPAY" &&
        new Date(row.expires_at).getTime() <= Date.now()
      ) {
        await this.pay.closeOrder(id);
        await this.db.pool.query(
          "UPDATE credit_recharges SET status='CLOSED' WHERE id=$1 AND status='PENDING'",
          [id],
        );
      }
    } catch (e) {
      if (
        e instanceof WechatResponseError &&
        ["ORDER_NOT_EXIST", "ORDERNOTEXIST"].includes(e.code) &&
        new Date(row.expires_at).getTime() <= Date.now()
      )
        await this.db.pool.query(
          "UPDATE credit_recharges SET status='CLOSED' WHERE id=$1 AND status='PENDING'",
          [id],
        );
      else
        throw new ApiError(
          502,
          "PAYMENT_QUERY_FAILED",
          "微信支付结果暂未确认，请稍后查询；积分会在确认到账后增加。",
        );
    }
    return order(
      (
        await this.db.pool.query("SELECT * FROM credit_recharges WHERE id=$1", [
          id,
        ])
      ).rows[0],
    );
  }
}
function validH5(value: string) {
  try {
    const u = new URL(value);
    return (
      u.protocol === "https:" &&
      u.hostname === "wx.tenpay.com" &&
      !u.username &&
      !u.password &&
      !u.port
    );
  } catch {
    return false;
  }
}
@Controller("credits")
export class CreditsController {
  constructor(
    @Inject(CreditsService) private credits: CreditsService,
    @Inject(AuthService) private auth: AuthService,
    @Inject(WechatPay) private pay: WechatPay,
  ) {}
  @Get("options") options() {
    return this.pay.options();
  }
  @Get("history") async history(
    @Req() req: FastifyRequest,
    @Query("page") page?: string,
  ) {
    return this.credits.history(
      (await this.auth.current(req)).id,
      historyPage(page),
    );
  }
  @Post("recharges")
  @HttpCode(200)
  async create(@Req() req: FastifyRequest, @Body() body: unknown) {
    const user = await this.auth.current(req);
    if (user.provider === "guest")
      throw new ApiError(
        403,
        "GUEST_RECHARGE",
        "请使用正式账号登录后充值，避免临时访客账号丢失积分。",
      );
    return this.credits.create(user.id, body, req.ip);
  }
  @Post("recharges/:id/resume")
  @HttpCode(200)
  async resume(@Req() req: FastifyRequest, @Param("id") id: string) {
    return this.credits.resume((await this.auth.current(req)).id, id);
  }
  @Post("recharges/:id/check")
  @HttpCode(200)
  async check(@Req() req: FastifyRequest, @Param("id") id: string) {
    return this.credits.check((await this.auth.current(req)).id, id);
  }
  @Post("wechat/v2/notify")
  @HttpCode(200)
  async notifyV2(@Body() raw: unknown, @Res() reply: FastifyReply) {
    try {
      const c = this.pay.settings;
      if (c.version !== "v2" || typeof raw !== "string")
        throw new Error("V2 callback unavailable");
      const data = parseWechatXml(raw);
      verifyWechatV2(c, data);
      if (data.return_code !== "SUCCESS" || data.result_code !== "SUCCESS")
        throw new Error("Payment not successful");
      await this.credits.settle(
        normalizeWechatV2(data),
        `v2:${data.transaction_id}`,
      );
      return reply
        .type("text/xml")
        .send(
          "<xml><return_code><![CDATA[SUCCESS]]></return_code><return_msg><![CDATA[OK]]></return_msg></xml>",
        );
    } catch {
      return reply
        .code(400)
        .type("text/xml")
        .send(
          "<xml><return_code><![CDATA[FAIL]]></return_code><return_msg><![CDATA[NOT_CONFIRMED]]></return_msg></xml>",
        );
    }
  }
  @Post("wechat/notify")
  @HttpCode(204)
  async notify(@Req() req: RawBodyRequest<FastifyRequest>) {
    const c = this.pay.settings;
    if (!req.rawBody)
      throw new ApiError(400, "INVALID_PAYMENT_BODY", "缺少支付原始报文。");
    const raw = req.rawBody.toString("utf8");
    verifyWechat(c, req.headers, raw);
    const body = JSON.parse(raw);
    await this.credits.settle(decryptWechat(c, body), body.id);
  }
}
@Controller("admin/credits")
export class AdminCreditsController {
  constructor(
    @Inject(AdminService) private admin: AdminService,
    @Inject(CreditsService) private credits: CreditsService,
  ) {}
  @Get(":userId") async history(
    @Req() req: FastifyRequest,
    @Param("userId") id: string,
    @Query("page") page?: string,
  ) {
    await this.admin.requireAdmin(req);
    return this.credits.history(uuid(id), historyPage(page));
  }
  @Post(":userId/recharges/:id/check")
  @HttpCode(200)
  async check(
    @Req() req: FastifyRequest,
    @Param("userId") user: string,
    @Param("id") id: string,
  ) {
    await this.admin.requireAdmin(req);
    return this.credits.check(uuid(user), id);
  }
}
