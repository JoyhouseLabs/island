import { Controller, Get, Inject, Req, Res } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { AuthService } from "./auth.js";
import { ApiError } from "../core/errors.js";
import { wechatLoginPage } from "./wechat-login-page.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const cookie = "island_joyhouse_oauth";
const path = "/api/auth/joyhouse";
export function learningReturnPath(value: unknown): string {
  if (value === "/read-along") return value;
  return typeof value === "string" && /^\/learn(?:\/(?:sessions|plans|attempts|reports)\/[0-9a-f-]{36}|\/(?:lessons|programs)\/[a-z0-9-]{2,40}|\/programs)?$/.test(value) ? value : "/island";
}
const opaque = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length >= 20 && value.length <= max && /^[A-Za-z0-9._~-]+$/.test(value);

/** BFF: the central token/account response never reaches the browser. */
@Controller("auth/joyhouse")
export class JoyhouseAuthController {
  constructor(@Inject(AuthService) private auth: AuthService) {}

  @Get("start") async start(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    const c = this.auth.config;
    if (!c.joyhouseOAuth) throw new ApiError(503, "AUTH_NOT_CONFIGURED", "统一登录尚未配置。");
    const returnPath = learningReturnPath((req.query as Record<string, unknown>).returnTo);
    const requested = (req.query as Record<string, unknown>).mode;
    if (requested !== undefined && requested !== "scan" && requested !== "h5" && requested !== "desktop")
      throw new ApiError(400, "INVALID_AUTH_MODE", "请选择微信快捷登录、扫码或微信内授权。");
    const mode = requested ?? (/MicroMessenger/i.test(req.headers["user-agent"] ?? "") ? "h5" : "desktop");
    reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
    const state = randomBytes(32).toString("base64url");
    const browser = randomBytes(32).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    await this.auth.db.pool.query("DELETE FROM joyhouse_oauth_attempts WHERE expires_at <= now()");
    await this.auth.db.pool.query(
      "INSERT INTO joyhouse_oauth_attempts(state_hash,browser_hash,verifier,return_path,expires_at) VALUES($1,$2,$3,$4,now()+interval '10 minutes')",
      [hash(state), hash(browser), verifier, returnPath],
    );
    reply.setCookie(cookie, browser, {
      httpOnly: true, secure: c.production, sameSite: "lax", path, maxAge: 600,
    });
    const params = new URLSearchParams({
      response_type: "code", client_id: c.joyhouseOAuth.clientId,
      redirect_uri: `${c.origin}${path}/callback`, state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    const authorizeUrl = `${c.joyhouseOAuth.origin}/oauth/authorize?${params}`;
    if (mode === "h5" || mode === "desktop") {
      // The existing central authorize API creates a PKCE transaction and redirects
      // to its scan gateway. Both login views retain that transaction, PKCE and
      // central identity resolution. Never follow arbitrary upstream redirects.
      try {
        const response = await fetch(authorizeUrl, { redirect: "manual", signal: AbortSignal.timeout(10000) });
        const location = response.headers.get("location");
        if (![302, 303, 307, 308].includes(response.status) || !location) throw new Error();
        const gateway = new URL(location);
        if (gateway.origin !== c.joyhouseOAuth.origin || gateway.username || gateway.password ||
            gateway.pathname !== "/api/v1/wechat/gw/scan" ||
            gateway.searchParams.get("origin") !== c.joyhouseOAuth.origin ||
            !opaque(gateway.searchParams.get("state"), 512)) throw new Error();
        if (mode === "h5") {
          const h5 = new URL("/api/v1/wechat/gw/h5", c.joyhouseOAuth.origin);
          h5.searchParams.set("origin", c.joyhouseOAuth.origin);
          h5.searchParams.set("state", gateway.searchParams.get("state")!);
          return reply.redirect(h5.href, 302);
        }
        const scan = await fetch(gateway.href, { redirect: "manual", signal: AbortSignal.timeout(10000) });
        const scanLocation = scan.headers.get("location");
        if (![302, 303, 307, 308].includes(scan.status) || !scanLocation) throw new Error();
        const provider = new URL(scanLocation);
        if (provider.origin !== "https://open.weixin.qq.com" || provider.username || provider.password ||
            provider.pathname !== "/connect/qrconnect" ||
            provider.searchParams.get("scope") !== "snsapi_login" ||
            provider.searchParams.get("response_type") !== "code" ||
            !/^wx[a-zA-Z0-9]{16}$/.test(provider.searchParams.get("appid") ?? "") ||
            !provider.searchParams.get("state")) throw new Error();
        const callback = new URL(provider.searchParams.get("redirect_uri") ?? "");
        if (callback.protocol !== "https:" || callback.username || callback.password) throw new Error();
        return reply
          .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-src https://open.weixin.qq.com; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
          .header("Permissions-Policy", 'local-network-access=(self "https://open.weixin.qq.com")')
          .type("text/html; charset=utf-8")
          .send(wechatLoginPage(provider, returnPath));
      } catch {
        await this.auth.db.pool.query("DELETE FROM joyhouse_oauth_attempts WHERE state_hash=$1", [hash(state)]);
        reply.clearCookie(cookie, { path });
        throw new ApiError(502, "AUTH_UNAVAILABLE", "微信授权服务暂时不可用，请稍后重新登录。");
      }
    }
    return reply.redirect(authorizeUrl, 302);
  }

  @Get("callback") async callback(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    const c = this.auth.config;
    if (!c.joyhouseOAuth) throw new ApiError(503, "AUTH_NOT_CONFIGURED", "统一登录尚未配置。");
    // No provider error details or credentials are reflected into HTML or URLs.
    const fail = (status: number, message: string) => reply.status(status).type("text/html; charset=utf-8").send(
      `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>登录未完成 · 心灵家园</title><body style="font-family:system-ui;background:#f5f5ec;color:#304c3e;padding:10vh 8vw;line-height:2"><h1>登录还没有完成</h1><p>${message}</p><a href="${path}/start">重新登录</a> · <a href="/island">返回小岛</a></body></html>`,
    );
    const query = req.query as Record<string, unknown>;
    const browser = req.cookies[cookie];
    if (!opaque(query.state, 128) || !opaque(browser, 128))
      return fail(400, "登录状态无效或已过期，请从这台设备重新发起登录。");
    // Consume only the matching browser's attempt; a forged callback cannot consume another browser's attempt.
    const consumed = await this.auth.db.pool.query<{ verifier: string; return_path: string }>(
      "DELETE FROM joyhouse_oauth_attempts WHERE state_hash=$1 AND browser_hash=$2 AND expires_at>now() RETURNING verifier, return_path",
      [hash(query.state), hash(browser)],
    );
    const attempt = consumed.rows[0];
    if (!attempt) return fail(400, "登录状态已过期或已使用，请重新发起登录。");
    reply.clearCookie(cookie, { path });
    if (query.error || !opaque(query.code, 2048)) return fail(400, "本次授权未完成，你可以重新登录，或先回到小岛。");
    let data: unknown;
    try {
      const response = await fetch(`${c.joyhouseOAuth.origin}/oauth/token`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ grant_type: "authorization_code", client_id: c.joyhouseOAuth.clientId,
          redirect_uri: `${c.origin}${path}/callback`, code: query.code, code_verifier: attempt.verifier }),
      });
      if (!response.ok) return fail(502, "授权服务未能完成登录，请重新发起授权。");
      data = await response.json();
    } catch { return fail(502, "统一登录服务暂时不可用，请稍后重试。"); }
    const account = data && typeof data === "object" && "account" in data ? data.account : null;
    if (!account || typeof account !== "object" || !("user_id" in account) ||
        typeof account.user_id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(account.user_id))
      return fail(502, "授权服务没有返回有效身份，请重新登录。");
    if (!("status" in account) || account.status !== "active")
      return fail(403, "该账号目前不可用，请联系账号服务管理员。");
    const name = "display_name" in account && typeof account.display_name === "string"
      ? account.display_name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 60) : "";
    // Trust only the immutable central subject. Ignore email, claimed role and all frontend identity fields.
    const user = await this.auth.resolve("joyhouse", c.joyhouseOAuth.origin, account.user_id, undefined, name);
    await this.auth.issue(user, reply, req.cookies.island_session);
    return reply.redirect(`${c.origin}${learningReturnPath(attempt.return_path)}`, 302);
  }
}
