import {
  Inject,
  Injectable,
  Controller,
  Get,
  Post,
  Param,
  Req,
  Res,
  Body,
} from "@nestjs/common";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import type { FastifyRequest, FastifyReply } from "fastify";
import type { User } from "@island/contracts";
import { CONFIG, type Config } from "./config.js";
import { Database } from "./database.js";
import { ApiError } from "./errors.js";
import { SlidingWindow } from "./llm.js";
import { PresenceHub } from "./presence.js";
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const cookieName = "island_session";
const guestCookie = "island_guest";
@Injectable()
export class AuthService {
  constructor(
    @Inject(Database) readonly db: Database,
    @Inject(CONFIG) readonly config: Config,
  ) {
    db.onAccessChange((event) => {
      if (event.kind === "session")
        void this.notifyRevocation(
          event.id,
          event.expiresAt ? new Date(event.expiresAt).getTime() : undefined,
        );
    });
  }
  private revocations = new Set<
    (hash: string, expiresAt?: number) => void | Promise<void>
  >();
  onSessionRevoked(
    listener: (hash: string, expiresAt?: number) => void | Promise<void>,
  ) {
    this.revocations.add(listener);
    return () => this.revocations.delete(listener);
  }
  private async notifyRevocation(tokenHash: string, expiresAt?: number) {
    await Promise.allSettled(
      [...this.revocations].map((listener) =>
        Promise.resolve().then(() => listener(tokenHash, expiresAt)),
      ),
    );
  }
  async revoke(token: string) {
    const tokenHash = hash(token);
    await this.db.pool.query("DELETE FROM sessions WHERE token_hash=$1", [
      tokenHash,
    ]);
    await this.notifyRevocation(tokenHash);
  }
  async current(req: FastifyRequest): Promise<User> {
    return (await this.sessionInfo(req)).user;
  }
  async sessionInfo(
    req: FastifyRequest,
  ): Promise<{ user: User; tokenHash: string; expiresAt: number }> {
    const token = req.cookies[cookieName];
    if (!token)
      throw new ApiError(401, "UNAUTHENTICATED", "请先登录，再同步你的家园。");
    const { rows } = await this.db.pool.query(
      "SELECT u.id,u.name,u.role,s.provider,s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()",
      [hash(token)],
    );
    if (!rows[0])
      throw new ApiError(401, "SESSION_EXPIRED", "登录已过期，请重新登录。");
    const { expires_at, ...user } = rows[0];
    return {
      user: user as User,
      tokenHash: hash(token),
      expiresAt: new Date(expires_at).getTime(),
    };
  }
  async issue(user: User, reply: FastifyReply, oldToken?: string, days = 14) {
    const token = randomBytes(32).toString("base64url");
    await this.db.transaction(async (c) => {
      if (oldToken)
        await c.query("DELETE FROM sessions WHERE token_hash=$1", [
          hash(oldToken),
        ]);
      await c.query(
        "INSERT INTO sessions(token_hash,user_id,provider,expires_at) VALUES($1,$2,$3,now() + make_interval(days => $4::int))",
        [hash(token), user.id, user.provider, days],
      );
    });
    if (oldToken) await this.notifyRevocation(hash(oldToken));
    reply.setCookie(cookieName, token, {
      httpOnly: true,
      secure: this.config.production,
      sameSite: "lax",
      path: "/",
      maxAge: days * 86400,
    });
  }
  /** Same browser keeps the same guest. New guests are rate-limited per IP. */
  private guestHits = new SlidingWindow();
  private allowNewGuest(ip: string) {
    return this.guestHits.allow(ip, 20, 3_600_000);
  }
  async enterGuest(name: string, subject: string | null, ip: string) {
    const existing = subject
      ? (
          await this.db.pool.query(
            "SELECT user_id FROM auth_identities WHERE provider='guest' AND app_id='local' AND subject=$1",
            [subject],
          )
        ).rows[0]
      : undefined;
    if (!existing && !this.allowNewGuest(ip))
      throw new ApiError(
        429,
        "TOO_MANY_GUESTS",
        "今天来的新朋友有点多，等一会儿再试试。",
      );
    const nextSubject = existing ? subject! : randomUUID();
    const user = await this.db.transaction(async (c) => {
      let userId = existing?.user_id as string | undefined;
      if (!userId) {
        userId = randomUUID();
        await c.query("INSERT INTO users(id,name) VALUES($1,$2)", [
          userId,
          name,
        ]);
        await c.query(
          "INSERT INTO auth_identities(id,user_id,provider,app_id,subject) VALUES($1,$2,'guest','local',$3)",
          [randomUUID(), userId, nextSubject],
        );
      } else {
        await c.query("UPDATE users SET name=$2 WHERE id=$1", [userId, name]);
      }
      const row = (
        await c.query("SELECT id,name,role FROM users WHERE id=$1", [userId])
      ).rows[0];
      return { ...row, provider: "guest" as const } satisfies User;
    });
    return { user, subject: nextSubject };
  }
  async resolve(
    provider: "development" | "wechat" | "joyhouse",
    appId: string,
    subject: string,
    unionId?: string,
    displayName?: string,
  ): Promise<User> {
    return this.db.transaction(async (c) => {
      await c.query(
        "SELECT pg_advisory_xact_lock(hashtext('island-identity-link'))",
      );
      const existing = (
        await c.query(
          "SELECT user_id FROM auth_identities WHERE provider=$1 AND app_id=$2 AND subject=$3",
          [provider, appId, subject],
        )
      ).rows[0];
      const unified =
        unionId && this.config.platformId
          ? (
              await c.query(
                "SELECT user_id FROM wechat_union_links WHERE platform_id=$1 AND union_id=$2",
                [this.config.platformId, unionId],
              )
            ).rows[0]
          : undefined;
      if (existing && unified && existing.user_id !== unified.user_id)
        throw new ApiError(
          409,
          "IDENTITY_CONFLICT",
          "账号关联存在冲突，请保留现有家园并联系管理员。",
        );
      let userId: string | undefined = existing?.user_id ?? unified?.user_id;
      if (!userId) {
        userId = randomUUID();
        await c.query("INSERT INTO users(id,name) VALUES($1,$2)", [
          userId,
          provider === "development"
            ? `旅人 · ${subject}`
            : displayName || "岛屿旅人",
        ]);
      }
      if (!existing)
        await c.query(
          "INSERT INTO auth_identities(id,user_id,provider,app_id,subject) VALUES($1,$2,$3,$4,$5)",
          [randomUUID(), userId, provider, appId, subject],
        );
      if (unionId && this.config.platformId && !unified)
        await c.query(
          "INSERT INTO wechat_union_links(platform_id,union_id,user_id) VALUES($1,$2,$3)",
          [this.config.platformId, unionId, userId],
        );
      const user = (
        await c.query("SELECT id,name,role FROM users WHERE id=$1", [userId])
      ).rows[0];
      return { ...user, provider } as User;
    });
  }
}
@Controller("auth")
export class AuthController {
  constructor(
    @Inject(AuthService) private auth: AuthService,
    @Inject(PresenceHub) private presence: PresenceHub,
  ) {}
  @Get("config") config() {
    const c = this.auth.config;
    return {
      development: c.devAuth,
      joyhouse: !!c.joyhouseOAuth,
      guest: true,
      website: !!(c.websiteId && c.websiteSecret),
      h5: !!(c.h5Id && c.h5Secret),
      storage: "postgresql",
    };
  }
  @Get("me") async me(@Req() req: FastifyRequest) {
    return this.auth.current(req);
  }
  @Post("development") async development(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (!this.auth.config.devAuth)
      throw new ApiError(404, "NOT_FOUND", "该入口不可用。");
    const name =
      typeof body === "object" && body !== null && "name" in body
        ? body.name
        : "demo";
    if (typeof name !== "string" || !/^[a-z0-9_-]{1,24}$/i.test(name))
      throw new ApiError(
        400,
        "INVALID_NAME",
        "开发身份只接受 1–24 个英文字母、数字或下划线。",
      );
    const user = await this.auth.resolve("development", "local", name);
    // Listed subjects become admins on login, bootstrapping the console.
    if (this.auth.config.adminSubjects.includes(name)) {
      await this.auth.db.pool.query(
        "UPDATE users SET role='admin' WHERE id=$1 AND role<>'admin'",
        [user.id],
      );
      user.role = "admin";
    }
    await this.auth.issue(user, reply, req.cookies[cookieName]);
    return user;
  }
  @Post("guest") async guest(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const raw =
      typeof body === "object" && body !== null && "name" in body
        ? (body as { name: unknown }).name
        : "";
    const name = typeof raw === "string" ? raw.trim() : "";
    if (name.length < 1 || name.length > 12 || /[\u0000-\u001f]/.test(name))
      throw new ApiError(400, "INVALID_NAME", "名字用 1 到 12 个字就好。");
    const cookie = req.cookies[guestCookie];
    const subject =
      typeof cookie === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        cookie,
      )
        ? cookie
        : null;
    const entered = await this.auth.enterGuest(
      name,
      subject,
      req.ip || "local",
    );
    reply.setCookie(guestCookie, entered.subject, {
      httpOnly: true,
      secure: this.auth.config.production,
      sameSite: "lax",
      path: "/",
      maxAge: 30 * 86400,
    });
    await this.auth.issue(entered.user, reply, req.cookies[cookieName], 1);
    return entered.user;
  }
  @Post("logout") async logout(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (req.cookies[cookieName]) {
      // Evict realtime sockets authenticated with exactly this session;
      // the same user's other devices (other sessions) stay connected.
      this.presence.evictSession(req.cookies[cookieName]);
      await this.auth.revoke(req.cookies[cookieName]!);
    }
    reply.clearCookie(cookieName, { path: "/" });
    return { ok: true };
  }
  @Get("wechat/:kind/start") async start(
    @Param("kind") kind: string,
    @Res() reply: FastifyReply,
  ) {
    const c = this.auth.config;
    const appId =
      kind === "website" ? c.websiteId : kind === "h5" ? c.h5Id : "";
    const secret = kind === "website" ? c.websiteSecret : c.h5Secret;
    if (!appId || !secret)
      throw new ApiError(
        503,
        "WECHAT_NOT_CONFIGURED",
        "微信应用尚未配置，真实登录暂不可用。",
      );
    const state = randomBytes(24).toString("hex"),
      browser = randomBytes(24).toString("hex");
    await this.auth.db.pool.query(
      "INSERT INTO auth_attempts(state_hash,browser_hash,kind,expires_at) VALUES($1,$2,$3,now()+interval '5 minutes')",
      [hash(state), hash(browser), kind],
    );
    reply.setCookie("island_oauth", browser, {
      httpOnly: true,
      secure: c.production,
      sameSite: "lax",
      path: "/api/auth/wechat",
      maxAge: 300,
    });
    const params = new URLSearchParams({
      appid: appId,
      redirect_uri: `${c.origin}/api/auth/wechat/${kind}/callback`,
      response_type: "code",
      scope: kind === "website" ? "snsapi_login" : "snsapi_userinfo",
      state,
    });
    return reply.redirect(
      `https://open.weixin.qq.com/connect/${kind === "website" ? "qrconnect" : "oauth2/authorize"}?${params}#wechat_redirect`,
    );
  }
  @Get("wechat/:kind/callback") async callback(
    @Param("kind") kind: string,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const query = req.query as Record<string, unknown>,
      state = query.state,
      code = query.code,
      browser = req.cookies.island_oauth,
      c = this.auth.config;
    if (
      !["website", "h5"].includes(kind) ||
      typeof state !== "string" ||
      state.length > 128 ||
      typeof code !== "string" ||
      code.length > 512 ||
      !browser
    )
      throw new ApiError(
        400,
        "INVALID_OAUTH",
        "授权无效或已过期，请重新登录。",
      );
    const consumed = await this.auth.db.pool.query(
      "DELETE FROM auth_attempts WHERE state_hash=$1 AND browser_hash=$2 AND kind=$3 AND expires_at>now() RETURNING state_hash",
      [hash(state), hash(browser), kind],
    );
    reply.clearCookie("island_oauth", { path: "/api/auth/wechat" });
    if (!consumed.rowCount)
      throw new ApiError(
        400,
        "INVALID_STATE",
        "授权已过期或已使用，请重新发起。",
      );
    const appId = kind === "website" ? c.websiteId : c.h5Id,
      secret = kind === "website" ? c.websiteSecret : c.h5Secret;
    if (!appId || !secret)
      throw new ApiError(503, "WECHAT_NOT_CONFIGURED", "微信应用尚未配置。");
    let data: Record<string, unknown>;
    try {
      const r = await fetch(
        `https://api.weixin.qq.com/sns/oauth2/access_token?${new URLSearchParams({ appid: appId, secret, code, grant_type: "authorization_code" })}`,
        { signal: AbortSignal.timeout(8000) },
      );
      if (!r.ok) throw new Error();
      data = (await r.json()) as Record<string, unknown>;
    } catch {
      throw new ApiError(
        502,
        "WECHAT_UNAVAILABLE",
        "微信服务暂时不可用，请重新登录。",
      );
    }
    if (
      data.errcode ||
      typeof data.openid !== "string" ||
      data.openid.length > 128 ||
      data.is_snapshotuser === 1
    )
      throw new ApiError(
        400,
        "WECHAT_DENIED",
        "未取得有效微信身份，请重新授权。",
      );
    const user = await this.auth.resolve(
      "wechat",
      appId,
      data.openid,
      typeof data.unionid === "string" && data.unionid.length < 128
        ? data.unionid
        : undefined,
    );
    await this.auth.issue(user, reply, req.cookies[cookieName]);
    return reply.redirect(`${c.origin}/`);
  }
}
