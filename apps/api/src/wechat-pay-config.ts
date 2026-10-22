import { createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { rechargePackSchema, type RechargePack } from "@island/contracts";
export type WechatPayConfig = {
  version?: "v2" | "v3";
  apiKey?: string;
  appId: string;
  mchId: string;
  serial: string;
  privateKey: string;
  apiV3Key: string;
  publicKeys: Record<string, string>;
  notifyUrl: string;
  h5: boolean;
  packs: RechargePack[];
};
/** No defaults for real-money prices, and no secrets in browser configuration. */
export function loadWechatPay(origin: string): WechatPayConfig | null {
  if (process.env.WECHAT_PAY_ENABLED !== "true") return null;
  const required = (name: string) => {
    const v = process.env[name]?.trim();
    if (!v) throw new Error(`${name} is required when WECHAT_PAY_ENABLED=true`);
    return v;
  };
  const mchId = required("WECHAT_PAY_MCH_ID"),
    appId = required("WECHAT_PAY_APP_ID");
  if (!/^\d{6,32}$/.test(mchId) || !/^wx[a-zA-Z0-9]{1,30}$/.test(appId))
    throw new Error("Invalid WeChat Pay merchant or AppID");
  if (!origin.startsWith("https://"))
    throw new Error("WeChat Pay requires HTTPS PUBLIC_ORIGIN");
  const values: unknown = JSON.parse(required("WECHAT_PAY_PACKS"));
  if (!Array.isArray(values) || !values.length || values.length > 10)
    throw new Error(
      "WECHAT_PAY_PACKS must contain 1–10 explicit recharge packs",
    );
  const packs = values.map((v) => rechargePackSchema.parse(v));
  if (new Set(packs.map((p) => p.id)).size !== packs.length)
    throw new Error("Recharge pack IDs must be unique");
  const version = process.env.WECHAT_PAY_VERSION ?? "v3";
  if (version === "v2") {
    const apiKey = required("WECHAT_PAY_API_KEY");
    if (!/^[A-Za-z0-9]{32}$/.test(apiKey))
      throw new Error("WECHAT_PAY_API_KEY must be 32 alphanumeric characters");
    return {
      version,
      apiKey,
      appId,
      mchId,
      serial: "",
      privateKey: "",
      apiV3Key: "",
      publicKeys: {},
      notifyUrl: `${origin}/api/credits/wechat/v2/notify`,
      h5: process.env.WECHAT_PAY_H5_ENABLED === "true",
      packs,
    };
  }
  if (version !== "v3") throw new Error("WECHAT_PAY_VERSION must be v2 or v3");
  const privateKey = readFileSync(
    required("WECHAT_PAY_PRIVATE_KEY_FILE"),
    "utf8",
  );
  const publicKey = readFileSync(
    required("WECHAT_PAY_PUBLIC_KEY_FILE"),
    "utf8",
  );
  const apiV3Key = required("WECHAT_PAY_API_V3_KEY"),
    serial = required("WECHAT_PAY_SERIAL"),
    publicId = required("WECHAT_PAY_PUBLIC_KEY_ID");
  if (!/^[A-Fa-f0-9]{1,64}$/.test(serial) || !/^PUB_KEY_ID_\d+$/.test(publicId))
    throw new Error("Invalid WeChat Pay certificate or public key ID");
  if (Buffer.byteLength(apiV3Key) !== 32)
    throw new Error("WECHAT_PAY_API_V3_KEY must be 32 bytes");
  if (
    createPrivateKey(privateKey).asymmetricKeyType !== "rsa" ||
    createPublicKey(publicKey).asymmetricKeyType !== "rsa"
  )
    throw new Error("WeChat Pay requires RSA keys");
  const publicKeys: Record<string, string> = { [publicId]: publicKey };
  if (process.env.WECHAT_PAY_PREVIOUS_PUBLIC_KEY_ID) {
    const id = required("WECHAT_PAY_PREVIOUS_PUBLIC_KEY_ID");
    if (!/^PUB_KEY_ID_\d+$/.test(id) || id === publicId)
      throw new Error("Invalid previous WeChat Pay public key ID");
    publicKeys[id] = readFileSync(
      required("WECHAT_PAY_PREVIOUS_PUBLIC_KEY_FILE"),
      "utf8",
    );
    createPublicKey(publicKeys[id]!);
  }
  return {
    version,
    appId,
    mchId,
    serial,
    privateKey,
    apiV3Key,
    publicKeys,
    notifyUrl: `${origin}/api/credits/wechat/notify`,
    h5: process.env.WECHAT_PAY_H5_ENABLED === "true",
    packs,
  };
}
