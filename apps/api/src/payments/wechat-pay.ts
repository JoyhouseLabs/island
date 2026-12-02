import { WechatResponseError } from "./wechat-error.js";
export { WechatResponseError } from "./wechat-error.js";
import { requestWechatV2, normalizeWechatV2 } from "./wechat-pay-v2.js";
import { Inject, Injectable } from "@nestjs/common";
import { createDecipheriv, randomBytes, sign, verify } from "node:crypto";
import type { WechatPayConfig } from "./wechat-pay-config.js";
import { ApiError } from "../core/errors.js";
import { CONFIG, type Config } from "../core/config.js";

export function verifyWechat(
  c: WechatPayConfig,
  headers: Record<string, string | string[] | undefined>,
  raw: string,
) {
  const time = headers["wechatpay-timestamp"],
    nonce = headers["wechatpay-nonce"],
    serial = headers["wechatpay-serial"],
    signature = headers["wechatpay-signature"];
  if (
    typeof time !== "string" ||
    !/^\d{10}$/.test(time) ||
    Math.abs(Date.now() / 1000 - Number(time)) > 300 ||
    typeof nonce !== "string" ||
    !nonce ||
    nonce.length > 256 ||
    typeof serial !== "string" ||
    typeof signature !== "string" ||
    !Object.hasOwn(c.publicKeys, serial) ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(signature) ||
    !verify(
      "RSA-SHA256",
      Buffer.from(`${time}\n${nonce}\n${raw}\n`),
      c.publicKeys[serial]!,
      Buffer.from(signature, "base64"),
    )
  )
    throw new ApiError(400, "INVALID_PAYMENT_SIGNATURE", "支付签名验证失败。");
}
export function decryptWechat(c: WechatPayConfig, body: any) {
  const r = body?.resource;
  if (
    body?.event_type !== "TRANSACTION.SUCCESS" ||
    body?.resource_type !== "encrypt-resource" ||
    typeof body.id !== "string" ||
    body.id.length > 100 ||
    r?.algorithm !== "AEAD_AES_256_GCM" ||
    r?.original_type !== "transaction" ||
    typeof r.ciphertext !== "string" ||
    typeof r.nonce !== "string" ||
    typeof r.associated_data !== "string"
  )
    throw new ApiError(400, "INVALID_PAYMENT_EVENT", "支付通知格式无效。");
  try {
    const encrypted = Buffer.from(r.ciphertext, "base64");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(c.apiV3Key),
      Buffer.from(r.nonce),
    );
    decipher.setAuthTag(encrypted.subarray(-16));
    decipher.setAAD(Buffer.from(r.associated_data));
    return JSON.parse(
      Buffer.concat([
        decipher.update(encrypted.subarray(0, -16)),
        decipher.final(),
      ]).toString("utf8"),
    );
  } catch {
    throw new ApiError(400, "INVALID_PAYMENT_RESOURCE", "支付通知解密失败。");
  }
}
@Injectable()
export class WechatPay {
  constructor(@Inject(CONFIG) private config: Config) {}
  get settings() {
    const c = this.config.wechatPay;
    if (!c)
      throw new ApiError(
        503,
        "RECHARGE_UNAVAILABLE",
        "微信充值暂未开放，请稍后再来。",
      );
    return c;
  }
  options() {
    const c = this.config.wechatPay;
    return { enabled: !!c, h5: c?.h5 ?? false, packs: c?.packs ?? [] };
  }
  async prepay(channel: "native" | "h5", payload: any, clientIp: string) {
    if (this.settings.version !== "v2")
      return this.request("POST", `/v3/pay/transactions/${channel}`, payload);
    const expiry = new Date(Date.parse(payload.time_expire) + 8 * 3600000)
      .toISOString()
      .replace(/[-:TZ]/g, "")
      .slice(0, 14);
    const result = await requestWechatV2(this.settings, "/pay/unifiedorder", {
      body: payload.description,
      out_trade_no: payload.out_trade_no,
      total_fee: payload.amount.total,
      fee_type: "CNY",
      spbill_create_ip: clientIp,
      notify_url: this.settings.notifyUrl,
      time_expire: expiry,
      trade_type: channel === "native" ? "NATIVE" : "MWEB",
      ...(channel === "native"
        ? { product_id: payload.out_trade_no }
        : {
            scene_info: JSON.stringify({
              h5_info: {
                type: "Wap",
                wap_url: new URL(this.settings.notifyUrl).origin,
                wap_name: "心灵家园",
              },
            }),
          }),
    });
    return { code_url: result.code_url, h5_url: result.mweb_url };
  }
  async queryOrder(id: string) {
    return this.settings.version === "v2"
      ? normalizeWechatV2(
          await requestWechatV2(this.settings, "/pay/orderquery", {
            out_trade_no: id,
          }),
        )
      : this.request(
          "GET",
          `/v3/pay/transactions/out-trade-no/${id}?mchid=${this.settings.mchId}`,
        );
  }
  async closeOrder(id: string) {
    return this.settings.version === "v2"
      ? requestWechatV2(this.settings, "/pay/closeorder", { out_trade_no: id })
      : this.request("POST", `/v3/pay/transactions/out-trade-no/${id}/close`, {
          mchid: this.settings.mchId,
        });
  }
  async request(
    method: "GET" | "POST",
    path: string,
    payload?: unknown,
  ): Promise<any> {
    const c = this.settings,
      body = payload === undefined ? "" : JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000)),
      nonce = randomBytes(16).toString("hex");
    const signature = sign(
      "RSA-SHA256",
      Buffer.from(`${method}\n${path}\n${timestamp}\n${nonce}\n${body}\n`),
      c.privateKey,
    ).toString("base64");
    let response: Response;
    try {
      response = await fetch(`https://api.mch.weixin.qq.com${path}`, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "Island-Credit/1.0",
          "Wechatpay-Serial": Object.keys(c.publicKeys)[0]!,
          Authorization: `WECHATPAY2-SHA256-RSA2048 mchid="${c.mchId}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${c.serial}",signature="${signature}"`,
        },
        ...(method === "POST" ? { body } : {}),
      });
      const raw = await response.text();
      verifyWechat(c, Object.fromEntries(response.headers.entries()), raw);
      const data = raw ? JSON.parse(raw) : {};
      if (!response.ok)
        throw new WechatResponseError(
          typeof data.code === "string" ? data.code : "UNKNOWN",
        );
      return data;
    } catch (e) {
      if (e instanceof WechatResponseError) throw e;
      throw new ApiError(
        502,
        "PAYMENT_UNAVAILABLE",
        "支付服务暂未确认结果，请重试或查询原订单；不会据此增加积分。",
      );
    }
  }
}
