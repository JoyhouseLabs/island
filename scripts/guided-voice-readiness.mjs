// Reports missing field names, never credentials. No external request is made.
export function readiness(env) {
  const configured = (keys) => keys.filter((k) => !env[k]?.trim());
  return [
    ["声网项目", configured(["AGORA_APP_ID", "AGORA_APP_CERTIFICATE"])],
    [
      "对话模型",
      configured(["AGORA_LLM_URL", "AGORA_LLM_KEY", "AGORA_LLM_MODEL"]),
    ],
    ["语音合成", configured(["AGORA_TTS_JSON"])],
  ].map(([label, missing]) => ({ label, missing }));
}
