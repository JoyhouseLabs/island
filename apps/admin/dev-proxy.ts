import type { ProxyOptions } from "vite";
/** Match the production admin proxy: only same-origin browser reads get an Origin. */
export function adminProxy(target: string): ProxyOptions {
  return {
    target,
    configure(proxy) {
      proxy.on("proxyReq", (forward, request) => {
        const host = request.headers.host ?? "";
        if (
          ["GET", "HEAD"].includes(request.method ?? "") &&
          request.headers["sec-fetch-site"] === "same-origin" &&
          !request.headers.origin &&
          /^(localhost|127\.0\.0\.1):\d+$/.test(host)
        )
          forward.setHeader("Origin", `http://${host}`);
      });
    },
  };
}
