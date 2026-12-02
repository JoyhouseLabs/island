import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { XMLBuilder, XMLParser, XMLValidator } from "fast-xml-parser";
import { ApiError } from "../core/errors.js";
import { WechatResponseError } from "./wechat-error.js";
import type { WechatPayConfig } from "./wechat-pay-config.js";
const parser = new XMLParser({
  parseTagValue: false,
  trimValues: false,
  ignoreAttributes: false,
});
export function parseWechatXml(raw: string): Record<string, string> {
  if (
    raw.length > 65536 ||
    /<!DOCTYPE|<!ENTITY/i.test(raw) ||
    XMLValidator.validate(raw) !== true
  )
    throw new ApiError(400, "INVALID_PAYMENT_XML", "支付报文格式无效。");
  const doc = parser.parse(raw),
    data = doc?.xml;
  // WeChat formats real replies with inter-element newlines. Preserve signed
  // field contents verbatim, but do not interpret XML layout as a payment field.
  for (const node of [doc, data]) {
    if (typeof node?.["#text"] === "string" && /^\s*$/.test(node["#text"]))
      delete node["#text"];
  }
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    Object.keys(doc).some((k) => k !== "xml" && k !== "?xml") ||
    Object.entries(data).some(
      ([k, v]) => !/^\w+$/.test(k) || typeof v !== "string",
    )
  )
    throw new ApiError(
      400,
      "INVALID_PAYMENT_XML",
      "支付报文必须是唯一的平面字段。",
    );
  return data;
}
export const wechatXml = (data: Record<string, string | number>) =>
  new XMLBuilder({ ignoreAttributes: false }).build({ xml: data }) as string;
export function signWechatV2(
  data: Record<string, string | number>,
  key: string,
  algorithm = String(data.sign_type ?? "MD5"),
) {
  if (!["MD5", "HMAC-SHA256"].includes(algorithm))
    throw new ApiError(400, "INVALID_PAYMENT_SIGNATURE", "支付签名类型无效。");
  const message =
    Object.keys(data)
      .filter((k) => k !== "sign" && data[k] !== "")
      .sort()
      .map((k) => `${k}=${data[k]}`)
      .join("&") + `&key=${key}`;
  return (
    algorithm === "MD5"
      ? createHash("md5").update(message)
      : createHmac("sha256", key).update(message)
  )
    .digest("hex")
    .toUpperCase();
}
export function verifyWechatV2(
  c: WechatPayConfig,
  data: Record<string, string>,
  algorithm = data.sign_type ?? "MD5",
) {
  if (!c.apiKey)
    throw new ApiError(503, "RECHARGE_UNAVAILABLE", "V2 微信支付暂未配置。");
  const expected = signWechatV2(data, c.apiKey, algorithm),
    actual = data.sign ?? "";
  if (
    actual.length !== expected.length ||
    !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
  )
    throw new ApiError(400, "INVALID_PAYMENT_SIGNATURE", "支付签名验证失败。");
  if (data.appid !== c.appId || data.mch_id !== c.mchId)
    throw new ApiError(400, "PAYMENT_MISMATCH", "支付商户信息不一致。");
}
export function normalizeWechatV2(d: Record<string, string>) {
  const t = d.time_end ?? "";
  return {
    appid: d.appid,
    mchid: d.mch_id,
    out_trade_no: d.out_trade_no,
    transaction_id: d.transaction_id,
    trade_state:
      d.trade_state ?? (d.result_code === "SUCCESS" ? "SUCCESS" : ""),
    trade_type: d.trade_type === "MWEB" ? "H5" : d.trade_type,
    success_time: /^\d{14}$/.test(t)
      ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(8, 10)}:${t.slice(10, 12)}:${t.slice(12, 14)}+08:00`
      : "",
    amount: {
      total: /^\d+$/.test(d.total_fee ?? "") ? Number(d.total_fee) : null,
      currency: d.fee_type || "CNY",
    },
  };
}
export async function requestWechatV2(
  c: WechatPayConfig,
  path: "/pay/unifiedorder" | "/pay/orderquery" | "/pay/closeorder",
  payload: Record<string, string | number>,
) {
  const data = {
    ...payload,
    appid: c.appId,
    mch_id: c.mchId,
    nonce_str: randomBytes(16).toString("hex"),
    sign_type: "HMAC-SHA256",
  };
  try {
    const response = await fetch(`https://api.mch.weixin.qq.com${path}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: {
        "Content-Type": "text/xml; charset=utf-8",
        "User-Agent": "Island-Credit/1.0",
      },
      body: wechatXml({ ...data, sign: signWechatV2(data, c.apiKey!) }),
    });
    const result = parseWechatXml(await response.text());
    if (!response.ok || result.return_code !== "SUCCESS")
      throw new ApiError(502, "PAYMENT_UNAVAILABLE", "微信支付通信暂未确认。");
    // Never act on unsigned error/status responses either.
    verifyWechatV2(c, result, result.sign_type ?? "HMAC-SHA256");
    if (result.result_code !== "SUCCESS")
      throw new WechatResponseError(result.err_code ?? "UNKNOWN");
    return result;
  } catch (e) {
    if (e instanceof WechatResponseError) throw e;
    throw new ApiError(
      502,
      "PAYMENT_UNAVAILABLE",
      "支付结果暂未确认，请重试原订单或查询。",
    );
  }
}
