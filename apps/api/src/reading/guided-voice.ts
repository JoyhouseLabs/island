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
import { AgoraGateway, type VoiceContext, type IslandVoiceContext } from "./agora.js";

type Scope = { user: string; session: string; book: string };
type Glasses = { device: string; revision: number; focusRevision?: number };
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
  // Only an active foreground call may renew its own lease. A lost DELETE,
  // process restart or stalled client cannot leave an account busy indefinitely.
  async renew(id: string, device: string | null) {
    await this.db.pool.query(
      `UPDATE guided_voice_sessions SET expires_at=now()+interval '6 minutes'
       WHERE id=$1 AND status='active' AND glasses_device IS NOT DISTINCT FROM $2::text
       AND expires_at>now() AND expires_at<now()+interval '3 minutes'`,
      [id, device],
    );
  }
  async state(s: Scope, heartbeat?: { id: unknown; device: string | null }) {
    const r = this.gateway
      ? (
          await this.db.pool.query(
            "SELECT id,status,passage_id,edition,expires_at<now()+interval '3 minutes' AS needs_renewal,glasses_device IS NOT NULL AS glasses FROM guided_voice_sessions WHERE user_id=$1 AND session_hash=$2 AND book_id=$3 AND status<>'ended' AND expires_at>now()",
            [s.user, s.session, s.book],
          )
        ).rows[0]
      : undefined;
    if (heartbeat && r?.status === "active" && r.needs_renewal && heartbeat.id === r.id)
      await this.renew(r.id, heartbeat.device);
    return {
      enabled: !!this.gateway,
      glassesEnabled: !!this.gateway?.glassesEnabled,
      ...(r
        ? {
            id: r.id,
            status: r.status,
            ...(r.glasses ? { transport: "glasses" } : {}),
            passageId: r.passage_id,
            version: r.edition,
          }
        : {}),
    };
  }
  async request(s: Scope, t: Target, glasses?: Glasses, focusRevision = glasses?.focusRevision ?? 0) {
    if (!this.gateway) throw unavailable();
    const id = randomUUID();
    const whip = glasses ? this.gateway.glassesTicket(id) : undefined;
    const { rows } = await this.db.transaction(async client => {
      await client.query("SELECT token_hash FROM sessions WHERE token_hash=$1 FOR UPDATE", [s.session]);
      const focus = await client.query("SELECT revision FROM companion_focus WHERE session_hash=$1 AND book_id=$2", [s.session,s.book]);
      if ((focus.rows[0]?.revision ?? 0) !== focusRevision) throw busy();
      return client.query(
        `INSERT INTO guided_voice_sessions(id,user_id,session_hash,book_id,passage_id,edition,status,expires_at,glasses_device,reading_revision,focus_revision)
        VALUES($1,$2,$3,$4,$5,$6,'requested',now()+interval '90 seconds',$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id`,
        [
          id,
          s.user,
          s.session,
          s.book,
          t.passageId,
          t.version,
          glasses?.device,
          glasses?.revision,
          focusRevision,
        ],
      );
    });
    if (!rows.length) {
      const existing = await this.state(s);
      if (
        glasses ||
        existing.transport ||
        existing.status !== "requested" ||
        existing.passageId !== t.passageId ||
        existing.version !== t.version
      )
        throw busy();
      return { id: existing.id };
    }
    return { id, ...(whip ? { whip } : {}) };
  }
  // Bind the paid start to its reserved transport, login, book and current page.
  async start(
    s: Scope,
    t: Target,
    id: string,
    ctx: VoiceContext,
    glasses?: Glasses,
    focusRevision = glasses?.focusRevision ?? 0,
  ) {
    const g = this.gateway;
    if (!g) throw unavailable();
    const r = await this.db.pool.query(
      `UPDATE guided_voice_sessions SET status='starting',started_at=now(),expires_at=now()+interval '6 minutes'
      WHERE id=$1 AND user_id=$2 AND session_hash=$3 AND book_id=$4 AND passage_id=$5 AND edition=$6 AND status='requested' AND expires_at>now()
      AND focus_revision=$9 AND COALESCE((SELECT revision FROM companion_focus WHERE session_hash=$3 AND book_id=$4),0)=$9
      AND glasses_device IS NOT DISTINCT FROM $7::text AND reading_revision IS NOT DISTINCT FROM $8::integer
      AND ($7::text IS NULL OR (
        EXISTS(SELECT 1 FROM guided_devices WHERE token_hash=$7 AND session_hash=$3 AND book_id=$4 AND expires_at>now())
        AND COALESCE((SELECT revision FROM guided_positions WHERE user_id=$2 AND book_id=$4),0)=$8))
      RETURNING id`,
      [
        id,
        s.user,
        s.session,
        s.book,
        t.passageId,
        t.version,
        glasses?.device,
        glasses?.revision,
        focusRevision,
      ],
    );
    if (!r.rowCount)
      throw new ApiError(
        409,
        "VOICE_START",
        "通话请求已失效或阅读位置已改变，请重新开始。",
      );
    await this.attach(id, ctx, !!glasses);
    return glasses ? { id } : { id, ...g.ticket(id) };
  }

  get islandGateway() {
    return this.gateway?.glassesEnabled ? this.gateway : null;
  }

  // Both modes reserve the same per-user slot before starting a paid agent.
  async attach(id: string, ctx: VoiceContext | IslandVoiceContext, glasses: boolean) {
    const g = this.gateway;
    if (!g) throw unavailable();
    let agent: string | undefined;
    try {
      agent = await g.join(id, ctx, !!glasses);
      const attached = await this.db.pool.query(
        `UPDATE guided_voice_sessions SET agent_id=$2,status=CASE WHEN status='starting' AND expires_at>now() THEN 'active' ELSE 'closing' END WHERE id=$1 RETURNING status`,
        [id, agent],
      );
      if (attached.rows[0]?.status !== "active") throw busy();
      return {agent};
    } catch (e) {
      if (agent) {
        await this.db.pool.query(
          "UPDATE guided_voice_sessions SET agent_id=$2,status='closing' WHERE id=$1",
          [id, agent],
        );
        await this.finish(id, agent, !!glasses);
      } else
        await this.db.pool.query(
          "UPDATE guided_voice_sessions SET status='ended' WHERE id=$1",
          [id],
        );
      throw e;
    }
  }
  private async finish(id: string, agent: string, glasses: boolean) {
    if (!this.gateway) return;
    try {
      await this.gateway.leave(agent, id, glasses);
    } catch {
      return;
    } // Persist closing so a later sweep retries leave.
    await this.db.pool.query(
      "UPDATE guided_voice_sessions SET status='ended',agent_id=NULL WHERE id=$1 AND status='closing'",
      [id],
    );
  }
  async stop(
    user: string,
    book: string,
    session?: string,
    id?: string,
    beforeRevision?: number,
  ) {
    if (!this.gateway) return { ok: true };
    const { rows } = await this.db.pool.query(
      `UPDATE guided_voice_sessions SET status=CASE WHEN status='requested' THEN 'ended' ELSE 'closing' END
      WHERE user_id=$1 AND book_id=$2 AND ($3::text IS NULL OR session_hash=$3) AND ($4::uuid IS NULL OR id=$4) AND ($5::int IS NULL OR reading_revision<$5) AND status<>'ended' RETURNING id,agent_id,glasses_device`,
      [user, book, session ?? null, id ?? null, beforeRevision ?? null],
    );
    for (const r of rows)
      if (r.agent_id) await this.finish(r.id, r.agent_id, !!r.glasses_device);
    return { ok: true };
  }
  async sweep() {
    if (!this.gateway || this.sweeping) return;
    this.sweeping = true;
    try {
      await this.db.pool
        .query(`UPDATE guided_voice_sessions v SET status=CASE WHEN status='requested' OR (agent_id IS NULL AND started_at<now()-interval '30 seconds') THEN 'ended' ELSE 'closing' END
        WHERE status<>'ended' AND (expires_at<=now() OR NOT EXISTS(SELECT 1 FROM sessions s WHERE s.token_hash=v.session_hash AND s.expires_at>now())
          OR (glasses_device IS NOT NULL AND NOT EXISTS(SELECT 1 FROM guided_devices d WHERE d.token_hash=v.glasses_device AND d.session_hash=v.session_hash AND d.expires_at>now()))
          OR (agent_id IS NULL AND started_at<now()-interval '30 seconds'))`);
      const { rows } = await this.db.pool.query(
        "SELECT id,agent_id,glasses_device FROM guided_voice_sessions WHERE status='closing' AND agent_id IS NOT NULL LIMIT 30",
      );
      await Promise.all(
        rows.map((r) => this.finish(r.id, r.agent_id, !!r.glasses_device)),
      );
      await this.db.pool.query(
        "DELETE FROM guided_voice_sessions WHERE status='ended' AND created_at<now()-interval '2 days'",
      );
    } finally {
      this.sweeping = false;
    }
  }
}
