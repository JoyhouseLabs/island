import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { CONFIG, type Config } from "../core/config.js";
import { Database } from "../core/database.js";
import { ApiError } from "../core/errors.js";
import { AgoraGateway, type VoiceContext } from "./agora.js";

type Scope = { user: string; session: string; book: string };
type Target = { version: number; passageId: string };
const unavailable = () =>
  new ApiError(
    503,
    "VOICE_DISABLED",
    "声网对话尚未开放，可以继续阅读和记录感想。",
  );
const busy = () =>
  new ApiError(409, "VOICE_BUSY", "已有会话或阅读位置已改变，请刷新后再试。");

@Injectable()
export class GuidedVoice implements OnModuleInit, OnModuleDestroy {
  private gateway: AgoraGateway | null;
  private timer?: ReturnType<typeof setInterval>;
  private sweeping = false;
  constructor(
    @Inject(Database) private db: Database,
    @Inject(CONFIG) config: Config,
  ) {
    this.gateway = config.guidedVoice
      ? new AgoraGateway(config.guidedVoice)
      : null;
  }
  onModuleInit() {
    if (this.gateway) {
      this.timer = setInterval(() => {
        void this.sweep().catch(() => {});
      }, 10_000);
      this.timer.unref();
    }
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }
  async state(s: Scope) {
    if (!this.gateway) return { enabled: false };
    const { rows } = await this.db.pool.query(
      "SELECT id,status,passage_id,edition FROM guided_voice_sessions WHERE user_id=$1 AND session_hash=$2 AND book_id=$3 AND status<>'ended' AND expires_at>now()",
      [s.user, s.session, s.book],
    );
    const r = rows[0];
    return {
      enabled: true,
      ...(r
        ? {
            id: r.id,
            status: r.status,
            passageId: r.passage_id,
            version: r.edition,
          }
        : {}),
    };
  }
  async request(s: Scope, t: Target) {
    if (!this.gateway) throw unavailable();
    const id = randomUUID();
    const { rows } = await this.db.pool.query(
      `INSERT INTO guided_voice_sessions(id,user_id,session_hash,book_id,passage_id,edition,status,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,'requested',now()+interval '90 seconds') ON CONFLICT DO NOTHING RETURNING id`,
      [id, s.user, s.session, s.book, t.passageId, t.version],
    );
    if (!rows.length) {
      const existing = await this.state(s);
      if (
        existing.status !== "requested" ||
        existing.passageId !== t.passageId ||
        existing.version !== t.version
      )
        throw busy();
      return { id: existing.id };
    }
    return { id };
  }
  // Only an authenticated phone can start a paid provider operation.
  async start(s: Scope, t: Target, id: string, ctx: VoiceContext) {
    const g = this.gateway;
    if (!g) throw unavailable();
    const r = await this.db.pool.query(
      `UPDATE guided_voice_sessions SET status='starting',started_at=now(),expires_at=now()+interval '5 minutes'
      WHERE id=$1 AND user_id=$2 AND session_hash=$3 AND book_id=$4 AND passage_id=$5 AND edition=$6 AND status='requested' AND expires_at>now()
      AND (SELECT count(*) FROM guided_voice_sessions WHERE user_id=$2 AND started_at>now()-interval '24 hours')<12 RETURNING id`,
      [id, s.user, s.session, s.book, t.passageId, t.version],
    );
    if (!r.rowCount)
      throw new ApiError(
        409,
        "VOICE_START",
        "请求已过期、已经启动或已达每日 12 次测试上限。",
      );
    let agent: string | undefined;
    try {
      agent = await g.join(id, ctx);
      const attached = await this.db.pool.query(
        `UPDATE guided_voice_sessions SET agent_id=$2,status=CASE WHEN status='starting' AND expires_at>now() THEN 'active' ELSE 'closing' END WHERE id=$1 RETURNING status`,
        [id, agent],
      );
      if (attached.rows[0]?.status !== "active") throw busy();
      return { id, ...g.ticket(id), seconds: 300 };
    } catch (e) {
      if (agent) {
        await this.db.pool.query(
          "UPDATE guided_voice_sessions SET agent_id=$2,status='closing' WHERE id=$1",
          [id, agent],
        );
        await this.finish(id, agent);
      } else
        await this.db.pool.query(
          "UPDATE guided_voice_sessions SET status='ended' WHERE id=$1",
          [id],
        );
      throw e;
    }
  }
  private async finish(id: string, agent: string) {
    if (!this.gateway) return;
    try {
      await this.gateway.leave(agent, id);
    } catch {
      return;
    } // Persist closing so a later sweep retries leave.
    await this.db.pool.query(
      "UPDATE guided_voice_sessions SET status='ended',agent_id=NULL WHERE id=$1 AND status='closing'",
      [id],
    );
  }
  async stop(user: string, book: string, session?: string, id?: string) {
    if (!this.gateway) return { ok: true };
    const { rows } = await this.db.pool.query(
      `UPDATE guided_voice_sessions SET status=CASE WHEN status='requested' THEN 'ended' ELSE 'closing' END
      WHERE user_id=$1 AND book_id=$2 AND ($3::text IS NULL OR session_hash=$3) AND ($4::uuid IS NULL OR id=$4) AND status<>'ended' RETURNING id,agent_id`,
      [user, book, session ?? null, id ?? null],
    );
    for (const r of rows) if (r.agent_id) await this.finish(r.id, r.agent_id);
    return { ok: true };
  }
  async sweep() {
    if (!this.gateway || this.sweeping) return;
    this.sweeping = true;
    try {
      await this.db.pool
        .query(`UPDATE guided_voice_sessions v SET status=CASE WHEN status='requested' OR (agent_id IS NULL AND started_at<now()-interval '30 seconds') THEN 'ended' ELSE 'closing' END
        WHERE status<>'ended' AND (expires_at<=now() OR NOT EXISTS(SELECT 1 FROM sessions s WHERE s.token_hash=v.session_hash AND s.expires_at>now())
          OR (agent_id IS NULL AND started_at<now()-interval '30 seconds'))`);
      const { rows } = await this.db.pool.query(
        "SELECT id,agent_id FROM guided_voice_sessions WHERE status='closing' AND agent_id IS NOT NULL LIMIT 30",
      );
      await Promise.all(rows.map((r) => this.finish(r.id, r.agent_id)));
      await this.db.pool.query(
        "DELETE FROM guided_voice_sessions WHERE status='ended' AND created_at<now()-interval '2 days'",
      );
    } finally {
      this.sweeping = false;
    }
  }
}
