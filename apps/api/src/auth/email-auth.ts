import {
  Body,
  Controller,
  Get,
  Inject,
  Injectable,
  Logger,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import {
  emailForgotSchema,
  emailLoginSchema,
  emailRegisterSchema,
  emailResetSchema,
  type EmailRegisterInput,
  type User,
} from "@island/contracts";
import { CONFIG, type Config } from "../core/config.js";
import { Database } from "../core/database.js";
import { ApiError } from "../core/errors.js";
import { SlidingWindow } from "../core/llm.js";
import {
  linkExpiredPage,
  resetDonePage,
  resetPage,
  verifiedPage,
} from "./email-pages.js";
import { Mailer } from "./mailer.js";
import { AuthService, sessionToken } from "./auth.js";
import { hashPassword, verifyPassword } from "./password.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const HOUR = 3_600_000,
  QUARTER_HOUR = 900_000;
type TokenKind = "verify" | "reset";
const VALID_FOR: Record<TokenKind, string> = {
  verify: "24 hours",
  reset: "30 minutes",
};

type Account = {
  user_id: string;
  email: string;
  password_hash: string;
  verified_at: Date | null;
  name: string;
  role: "user" | "admin";
};
const ACCOUNT = "SELECT a.user_id, a.email, a.password_hash, a.verified_at, u.name, u.role FROM email_accounts a JOIN users u ON u.id = a.user_id";

type Schema<T> = {
  safeParse(input: unknown):
    | { success: true; data: T }
    | { success: false; error: { issues: { message: string }[] } };
};
/** The request body as the shared schema has it, or the first thing wrong
 *  with it, in the schema's own words. */
function parse<T>(schema: Schema<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new ApiError(
      400,
      "INVALID_INPUT",
      parsed.error.issues[0]?.message ?? "请检查填写的内容。",
    );
  return parsed.data;
}
const ipOf = (req: FastifyRequest) => req.ip || "local";
const notAvailable = () => new ApiError(404, "NOT_FOUND", "该入口不可用。");

@Injectable()
export class EmailAuthService {
  /** Attempts by key, for the controller's limits. */
  readonly hits = new SlidingWindow();
  private readonly mailer: Mailer | null;
  private readonly logger = new Logger(EmailAuthService.name);
  // Checked for an address that has no account, so that a wrong address
  // costs the same scrypt as a wrong password and the reply time tells
  // nothing about who is registered.
  private readonly decoy = hashPassword(randomBytes(16).toString("hex"));

  constructor(
    @Inject(Database) readonly db: Database,
    @Inject(CONFIG) readonly config: Config,
    @Inject(AuthService) readonly auth: AuthService,
  ) {
    const { smtp, from } = config.emailAuth ?? {};
    this.mailer = smtp ? new Mailer(smtp, from ?? "") : null;
  }
  onApplicationShutdown() {
    this.mailer?.close();
  }

  /** Whether mail can be sent from this server. */
  get canMail() {
    return !!this.mailer;
  }

  /** A new account for an address, signed in on the spot. The user, the
   *  identity and the password are written in one transaction: an address
   *  ends up registered completely or not at all. */
  async register(input: EmailRegisterInput): Promise<Account> {
    const email = input.email.toLowerCase(),
      name = input.name?.trim() || "岛屿旅人",
      password_hash = await hashPassword(input.password);
    return this.db.transaction(async (c) => {
      const userId = await this.auth.insertIdentity(
        c,
        "email",
        "local",
        email,
        name,
      );
      await c.query(
        "INSERT INTO email_accounts(user_id,email,password_hash) VALUES($1,$2,$3)",
        [userId, email, password_hash],
      );
      return {
        user_id: userId,
        email,
        password_hash,
        verified_at: null,
        name,
        role: "user",
      } satisfies Account;
    });
  }

  private async find(email: string): Promise<Account | undefined> {
    return (await this.db.pool.query(`${ACCOUNT} WHERE a.email=$1`, [email]))
      .rows[0];
  }

  /** The account behind an address and password. One refusal for an address
   *  that is not registered and for a wrong password. */
  async login(address: string, password: string): Promise<Account> {
    const account = await this.find(address.toLowerCase());
    const right = await verifyPassword(
      password,
      account?.password_hash ?? (await this.decoy),
    );
    if (!account || !right)
      throw new ApiError(401, "INVALID_CREDENTIALS", "邮箱或密码不对。");
    return account;
  }

  async account(userId: string): Promise<Account | undefined> {
    return (
      await this.db.pool.query(`${ACCOUNT} WHERE a.user_id=$1`, [userId])
    ).rows[0];
  }

  user(account: Account): User {
    return {
      id: account.user_id,
      name: account.name,
      role: account.role,
      provider: "email",
      email: { address: account.email, verified: !!account.verified_at },
    };
  }

  /** A fresh one-use token. It replaces the one of its kind before it, and
   *  the expired ones of every kind are swept out with it. */
  private async token(userId: string, kind: TokenKind): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    await this.db.transaction(async (c) => {
      await c.query(
        "DELETE FROM email_tokens WHERE (user_id=$1 AND kind=$2) OR expires_at<=now()",
        [userId, kind],
      );
      await c.query(
        "INSERT INTO email_tokens(token_hash,user_id,kind,expires_at) VALUES($1,$2,$3,now() + $4::interval)",
        [hash(token), userId, kind, VALID_FOR[kind]],
      );
    });
    return token;
  }
  /** Whether a mailed link may still be opened, without spending it. */
  async hasToken(token: string, kind: TokenKind) {
    return !!(
      await this.db.pool.query(
        "SELECT 1 FROM email_tokens WHERE token_hash=$1 AND kind=$2 AND expires_at>now()",
        [hash(token), kind],
      )
    ).rows[0];
  }
  /** Spend a token: the row goes only if it is the right kind and still
   *  valid, so a token is used once whatever the timing. */
  private async spend(token: string, kind: TokenKind) {
    return (
      await this.db.pool.query(
        "DELETE FROM email_tokens WHERE token_hash=$1 AND kind=$2 AND expires_at>now() RETURNING user_id",
        [hash(token), kind],
      )
    ).rows[0]?.user_id as string | undefined;
  }

  private async mail(account: Account, kind: TokenKind) {
    if (!this.mailer) return;
    const token = await this.token(account.user_id, kind),
      link = `${this.config.origin}/api/auth/email/${kind}?token=${encodeURIComponent(token)}`,
      linkHtml = link.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const mail =
      kind === "verify"
        ? {
            subject: "确认你的邮箱 · 心灵家园",
            text: `你好！\n\n有人用这个邮箱在「心灵家园」注册了账号。打开下面的链接，确认这个邮箱是你的：\n\n${link}\n\n链接 24 小时内有效。确认之后，忘记密码时可以通过这个邮箱找回来。\n如果不是你注册的，不用理会这封邮件。\n\n—— 心灵家园`,
            html: `<p>你好！</p><p>有人用这个邮箱在「心灵家园」注册了账号。打开下面的链接，确认这个邮箱是你的：</p><p><a href="${linkHtml}">确认我的邮箱</a></p><p style="color:#7c8b7d;font-size:13px">链接 24 小时内有效。确认之后，忘记密码时可以通过这个邮箱找回来。<br>如果不是你注册的，不用理会这封邮件。</p><p style="color:#7c8b7d;font-size:13px">—— 心灵家园</p>`,
          }
        : {
            subject: "重置密码 · 心灵家园",
            text: `你好！\n\n我们收到一个重置「心灵家园」密码的请求。打开下面的链接，设置新密码：\n\n${link}\n\n链接 30 分钟内有效，只能用一次。如果不是你申请的，不用理会这封邮件，密码不会改变。\n\n—— 心灵家园`,
            html: `<p>你好！</p><p>我们收到一个重置「心灵家园」密码的请求。打开下面的链接，设置新密码：</p><p><a href="${linkHtml}">设置新密码</a></p><p style="color:#7c8b7d;font-size:13px">链接 30 分钟内有效，只能用一次。如果不是你申请的，不用理会这封邮件，密码不会改变。</p><p style="color:#7c8b7d;font-size:13px">—— 心灵家园</p>`,
          };
    await this.mailer.send(account.email, mail);
  }
  /** The confirmation mail. Rejects when it could not be sent. */
  sendVerification(account: Account) {
    return this.mail(account, "verify");
  }
  /** The confirmation mail for an account that has just been opened. It goes
   *  out in the background: the account works whether or not it arrives. */
  verifyLater(account: Account) {
    void this.sendVerification(account).catch((error: unknown) =>
      this.logger.warn(
        `A confirmation mail could not be sent: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  }
  /** The reset mail, if the address has an account. Nothing is reported
   *  either way: not whether the address is registered, not whether the mail
   *  went out. */
  async sendReset(address: string): Promise<void> {
    const account = await this.find(address.toLowerCase());
    if (!account) return;
    await this.mail(account, "reset").catch((error: unknown) =>
      this.logger.warn(
        `A password reset mail could not be sent: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  }

  async verify(token: string) {
    const userId = await this.spend(token, "verify");
    if (!userId) return false;
    await this.db.pool.query(
      "UPDATE email_accounts SET verified_at=coalesce(verified_at, now()) WHERE user_id=$1",
      [userId],
    );
    return true;
  }

  /** Set a new password through a reset link. Every session of the account
   *  ends with it: whoever asked may have lost the password to someone. */
  async reset(token: string, password: string): Promise<void> {
    // Hashed first, so that a bad link costs the same as a good one.
    const password_hash = await hashPassword(password);
    const userId = await this.db.transaction(async (c) => {
      const userId = (
        await c.query(
          "DELETE FROM email_tokens WHERE token_hash=$1 AND kind='reset' AND expires_at>now() RETURNING user_id",
          [hash(token)],
        )
      ).rows[0]?.user_id as string | undefined;
      if (!userId) return;
      await c.query(
        "UPDATE email_accounts SET password_hash=$2 WHERE user_id=$1",
        [userId, password_hash],
      );
      await c.query("DELETE FROM email_tokens WHERE user_id=$1", [userId]);
      await c.query("DELETE FROM sessions WHERE user_id=$1", [userId]);
      return userId;
    });
    if (!userId)
      throw new ApiError(
        400,
        "INVALID_LINK",
        "这个链接已经用过或已过期，请重新申请。",
      );
  }
}

@Controller("auth/email")
export class EmailAuthController {
  constructor(
    @Inject(EmailAuthService) private email: EmailAuthService,
    @Inject(AuthService) private auth: AuthService,
  ) {}
  private get enabled() {
    return !!this.auth.config.emailAuth;
  }
  private limited(key: string, limit: number, windowMs: number) {
    if (!this.email.hits.allow(key, limit, windowMs))
      throw new ApiError(429, "TOO_MANY_ATTEMPTS", "试的次数有点多，过一会儿再来。");
  }
  /** A page of the API's own: no script, its styles, and a form back to itself. */
  private page(reply: FastifyReply, html: string) {
    // A page answers 200 even to the form's POST, which Nest would else give 201.
    return reply
      .status(200)
      .type("text/html; charset=utf-8")
      .header(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      )
      .header("X-Robots-Tag", "noindex")
      .send(html);
  }
  private query(req: FastifyRequest, name: string) {
    const value = (req.query as Record<string, unknown>)[name];
    return typeof value === "string" && value.length <= 128 ? value : "";
  }
  /** The home of whichever site sent the mail: the game's or the console's. */
  private get home() {
    return this.auth.config.origin;
  }

  @Post("register") async register(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (!this.enabled) throw notAvailable();
    const input = parse(emailRegisterSchema, body);
    this.limited(`register:${ipOf(req)}`, 5, HOUR);
    const account = await this.email.register(input);
    const user = this.email.user(account);
    await this.auth.issue(user, reply, sessionToken(req));
    // The confirmation is a courtesy, not a condition: the account works
    // unconfirmed, and a mail server that is down must not fail the sign-up.
    this.email.verifyLater(account);
    return user;
  }

  @Post("login") async login(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (!this.enabled) throw notAvailable();
    const input = parse(emailLoginSchema, body);
    this.limited(`login:${ipOf(req)}`, 20, QUARTER_HOUR);
    // Failures are what is counted per address, so that someone guessing is
    // slowed while someone signing in from a busy address is not stopped.
    const key = `login-failed:${input.email.toLowerCase()}`;
    if (!this.email.hits.peek(key, 10, QUARTER_HOUR))
      throw new ApiError(429, "TOO_MANY_ATTEMPTS", "试的次数有点多，过一会儿再来。");
    try {
      const user = this.email.user(
        await this.email.login(input.email, input.password),
      );
      await this.auth.issue(user, reply, sessionToken(req));
      return user;
    } catch (error) {
      if (error instanceof ApiError && error.getStatus() === 401)
        this.email.hits.record(key);
      throw error;
    }
  }

  @Post("forgot") async forgot(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    // Without a mail server nothing could be sent, so there is no entry.
    if (!this.enabled || !this.email.canMail) throw notAvailable();
    const input = parse(emailForgotSchema, body);
    this.limited(`forgot:${ipOf(req)}`, 5, HOUR);
    this.limited(`forgot:${input.email.toLowerCase()}`, 3, HOUR);
    await this.email.sendReset(input.email);
    return {
      ok: true,
      message:
        "如果这个邮箱注册过，我们会发一封重置密码的邮件，请留意收件箱和垃圾邮件文件夹。",
    };
  }

  @Get("reset") async resetForm(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    if (!this.enabled) throw notAvailable();
    const token = this.query(req, "token");
    return this.page(
      reply,
      token && (await this.email.hasToken(token, "reset"))
        ? resetPage(this.home, token)
        : linkExpiredPage(this.home, "重置密码"),
    );
  }

  @Post("reset") async reset(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    if (!this.enabled) throw notAvailable();
    const input = parse(emailResetSchema, body);
    this.limited(`reset:${ipOf(req)}`, 20, QUARTER_HOUR);
    await this.email.reset(input.token, input.password);
    // The form on the reset page posts the ordinary way and gets a page back.
    if (
      String(req.headers["content-type"]).startsWith(
        "application/x-www-form-urlencoded",
      )
    )
      return this.page(reply, resetDonePage(this.home));
    return reply.send({ ok: true });
  }

  @Get("verify") async verify(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    if (!this.enabled) throw notAvailable();
    const token = this.query(req, "token");
    return this.page(
      reply,
      token && (await this.email.verify(token))
        ? verifiedPage(this.home)
        : linkExpiredPage(this.home, "确认邮箱"),
    );
  }

  @Post("verify/resend") async resend(@Req() req: FastifyRequest) {
    if (!this.enabled) throw notAvailable();
    const user = await this.auth.current(req);
    const account = user.email
      ? await this.email.account(user.id)
      : undefined;
    if (!account || !this.email.canMail) throw notAvailable();
    this.limited(`resend:${user.id}`, 3, HOUR);
    if (!account.verified_at) await this.email.sendVerification(account);
    return { ok: true };
  }
}
