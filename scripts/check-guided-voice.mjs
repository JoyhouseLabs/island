// Run after the API build, with the target service's environment loaded.
// Does not contact the provider, create sessions, or print credentials.
import { loadAgora, AgoraGateway } from "../apps/api/dist/reading/agora.js";
import { readiness } from "./guided-voice-readiness.mjs";
const stages = readiness(process.env);
for (const { label, missing } of stages)
  console.log(
    label + (missing.length ? "缺少 " + missing.join("、") : "所需字段已填写"),
  );
console.log(
  "当前服务开关" +
    (process.env.GUIDED_VOICE_ENABLED === "true" ? "已开启" : "已关闭"),
);
try {
  const cfg = loadAgora({ ...process.env, GUIDED_VOICE_ENABLED: "true" });
  const gateway = new AgoraGateway(cfg);
  const id = "00000000-0000-4000-8000-000000000001";
  const ticket = gateway.ticket(id);
  if (gateway.glassesEnabled) {
    gateway.glassesTicket(id);
    console.log("眼镜双向 WHIP 地址与本地签名已检查，项目开通状态待联网验证。");
  } else console.log("眼镜直连未配置 AGORA_WHIP_BASE_URL。");
  if (!ticket.token.startsWith("007"))
    throw Error("Unable to sign an RTC token");
  console.log(
    "本地配置和 RTC 签名已检查。未访问声网，未验证密钥是否属于项目、引擎额度或真机音频。",
  );
} catch (error) {
  const allowed =
    /^(?:Missing AGORA_[A-Z_]+ for guided reading voice|Invalid Agora project credentials|Invalid AGORA_PIPELINE_ID|AGORA_WHIP_BASE_URL must be an HTTPS origin|Invalid AGORA_TTS_JSON(?: vendor or params)?|AGORA_LLM_URL must be an HTTPS endpoint without credentials or query|Configure both AGORA_CUSTOMER_ID and AGORA_CUSTOMER_SECRET, or leave both unset)$/;
  console.error(
    allowed.test(error.message)
      ? error.message
      : "声网配置无效，请检查项目凭据及模型服务地址。",
  );
  process.exitCode = 1;
}
