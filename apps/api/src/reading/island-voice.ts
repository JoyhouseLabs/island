import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { islandLocation, type IslandView } from "@island/contracts";
import { Database } from "../core/database.js";
import { ApiError } from "../core/errors.js";
import { ContentService } from "../content/content.js";
import { GuidedVoice } from "./guided-voice.js";
import type { IslandVoiceContext } from "./agora.js";

// Outside the book-id grammar. Use the same account lock and disconnect cleanup as reading. passage_id identifies the island in this scope.
const scope = "@island";
const unavailable = () =>
  new ApiError(
    409,
    "GUIDE_VOICE_UNAVAILABLE",
    "请确认眼镜配对、当前视野和通话状态。",
  );
type Link = {
  user_id: string;
  world_id: string;
  session_hash: string;
  device_hash: string;
  producer_hash: string;
  fresh: boolean;
  snapshot: IslandView | null;
  revision: number;
};
type Call = {
  id: string;
  agent: string;
  user: string;
  producer: string;
  revision: number;
  lastSeen: number;
  updating: boolean;
  checking: boolean;
  checkedAt: number;
  lastKey?: string;
  caption?: { key: string; text: string };
  timer: ReturnType<typeof setInterval>;
};

@Injectable()
export class IslandVoice implements OnModuleDestroy {
  private readonly calls = new Map<string, Call>();
  constructor(
    @Inject(Database) private db: Database,
    @Inject(GuidedVoice) private voice: GuidedVoice,
    @Inject(ContentService) private content: ContentService,
  ) {}
  get enabled() {
    return !!this.voice.islandGateway;
  }

  private async context(link: Link): Promise<IslandVoiceContext> {
    const v = link.snapshot;
    if (!v || !link.fresh)
      return { kind: "island", location: "视野暂停，请等游戏窗口回到前台" };
    const context: IslandVoiceContext = {
      kind: "island",
      location: islandLocation(v),
      facing: v.facing?.name,
      nearby: v.nearby?.name,
      hint: v.hint,
    };
    if (v.area === "room" && v.room === "library" && v.reading) {
      const { book, page } = v.reading;
      // Resolve a published edition visible to this owner; never trust a text
      // body or a PDF hash from a browser, or read a note/chat table here.
      const edition = await this.content.bookEdition(link.user_id, book);
      if (edition) {
        const text = edition.readerPdf
          ? (
              await this.db.pool.query(
                "SELECT left(body,1600) AS body FROM guided_pdf_pages WHERE pdf_sha=$1 AND page=$2",
                [edition.readerPdf, page],
              )
            ).rows[0]?.body
          : edition.book.chapters[page - 1]?.lines.join(" ").slice(0, 1600);
        context.reading = { title: edition.book.title, page, text };
      }
    }
    return context;
  }
  async reserve(link: Link) {
    const g = this.voice.islandGateway;
    if (!g || !link.world_id || !link.fresh || !link.snapshot)
      throw unavailable();
    const id = randomUUID();
    const whip = g.glassesTicket(id);
    const r = await this.db.pool.query(
      `INSERT INTO guided_voice_sessions(id,user_id,session_hash,book_id,passage_id,edition,status,expires_at,glasses_device)
       VALUES($1,$2,$3,$4,$5,$6,'requested',now()+interval '60 seconds',$7)
       ON CONFLICT DO NOTHING RETURNING id`,
      [
        id,
        link.user_id,
        link.session_hash,
        scope,
        link.world_id,
        link.revision,
        link.device_hash,
      ],
    );
    if (!r.rowCount)
      throw new ApiError(409, "VOICE_BUSY", "已有通话，请先结束。");
    return { id, whip };
  }

  async start(link: Link, id: string) {
    if (!this.enabled || !link.world_id || !link.fresh || !link.snapshot)
      throw unavailable();
    const context = await this.context(link);
    const r = await this.db.pool.query(
      `UPDATE guided_voice_sessions v SET status='starting',started_at=now(),expires_at=now()+interval '6 minutes'
       FROM companion_island_links l JOIN guided_devices d ON l.device_hash=d.token_hash
       JOIN sessions s ON s.token_hash=d.session_hash
       WHERE v.id=$1 AND v.user_id=$2 AND v.session_hash=$3 AND v.book_id=$4 AND v.passage_id=$5
       AND v.glasses_device=$6 AND v.status='requested' AND v.expires_at>now()
       AND s.user_id=v.user_id AND s.token_hash=v.session_hash AND d.token_hash=v.glasses_device
       AND d.expires_at>now() AND s.expires_at>now() AND l.world_id::text=v.passage_id AND l.user_id=v.user_id
       AND l.revision=$7 AND l.producer_hash=$8 AND l.updated_at>now()-interval '18 seconds' AND l.snapshot IS NOT NULL
       RETURNING v.id`,
      [
        id,
        link.user_id,
        link.session_hash,
        scope,
        link.world_id,
        link.device_hash,
        link.revision,
        link.producer_hash,
      ],
    );
    if (!r.rowCount) throw unavailable();
    const result = await this.voice.attach(id, context, true);
    const agent = result.agent;
    const device = link.device_hash;
    const previous = this.calls.get(device);
    if (previous) clearInterval(previous.timer);
    const call: Call = {
      id,
      agent,
      user: link.user_id,
      producer: link.producer_hash,
      revision: link.revision,
      lastSeen: Date.now(),
      updating: false,
      checking: false,
      checkedAt: 0,
      timer: setInterval(() => void this.refresh(device, call), 1000),
    };
    call.timer.unref();
    this.calls.set(device, call);
    return { id };
  }

  // One update at a time per live agent. Always sample the newest committed
  // view. A scene transition never starts a second RTC channel.
  private async refresh(device: string, c: Call) {
    if (c.updating || this.calls.get(device) !== c) return;
    c.updating = true;
    try {
      const g = this.voice.islandGateway;
      if (!g || Date.now() - c.lastSeen > 18000) throw unavailable();
      const { rows } = await this.db.pool.query<Link & { needs_renewal: boolean }>(
        `SELECT l.*, v.expires_at<now()+interval '3 minutes' AS needs_renewal, (l.updated_at>now()-interval '18 seconds') AS fresh
        FROM guided_voice_sessions v JOIN companion_island_links l ON l.device_hash=v.glasses_device
        JOIN guided_devices d ON d.token_hash=l.device_hash AND d.session_hash=v.session_hash
        JOIN sessions s ON s.token_hash=d.session_hash AND s.user_id=v.user_id
        WHERE v.id=$1 AND v.status='active' AND v.expires_at>now() AND v.user_id=l.user_id
        AND l.world_id::text=v.passage_id AND l.producer_hash=$2 AND d.expires_at>now() AND s.expires_at>now()`,
        [c.id, c.producer],
      );
      const link = rows[0];
      if (!link || !link.fresh) throw unavailable();
      if (link.needs_renewal) await this.voice.renew(c.id, device);
      if (link.revision !== c.revision) {
        c.caption = undefined;
        const context = await this.context(link);
        if (this.calls.get(device) !== c) return;
        await g.updateGuide(c.agent, c.id, context);
        c.revision = link.revision;
      }
      if (!c.checking && link.snapshot && Date.now() - c.checkedAt >= 2000) {
        const revision = c.revision;
        c.checkedAt = Date.now();
        c.checking = true;
        void g
          .latestReply(c.agent, c.id)
          .then((reply) => {
            if (!reply || this.calls.get(device) !== c) return;
            if (reply.hangup) return this.close(device, c);
            if (reply.key === c.lastKey) return;
            c.lastKey = reply.key;
            if (revision === c.revision) c.caption = reply;
          })
          .catch(() => {})
          .finally(() => {
            c.checking = false;
          });
      }
    } catch {
      // Fail closed rather than continue answering about a previous scene.
      await this.close(device, c).catch(() => {});
    } finally {
      c.updating = false;
    }
  }

  state(link: Link) {
    const call = this.calls.get(link.device_hash);
    if (!call || call.producer !== link.producer_hash)
      return { enabled: this.enabled };
    call.lastSeen = Date.now();
    const synced =
      call.revision === link.revision && !!link.snapshot && link.fresh;
    return {
      enabled: this.enabled,
      id: call.id,
      synced,
      caption: synced ? call.caption : undefined,
    };
  }

  private close(device: string, c: Call) {
    clearInterval(c.timer);
    if (this.calls.get(device) === c) this.calls.delete(device);
    return this.voice.stop(c.user, scope, undefined, c.id);
  }
  async stop(link: Link, id: string) {
    const c = this.calls.get(link.device_hash);
    if (c?.id === id) return this.close(link.device_hash, c);
    // Also cancel reservations and starts that have not yet finished joining.
    const { rowCount } = await this.db.pool.query(
      "SELECT 1 FROM guided_voice_sessions WHERE id=$1 AND glasses_device=$2 AND book_id=$3",
      [id, link.device_hash, scope],
    );
    if (rowCount)
      return this.voice.stop(link.user_id, scope, link.session_hash, id);
    return { ok: true };
  }
  async onModuleDestroy() {
    await Promise.allSettled(
      [...this.calls].map(([device, c]) => this.close(device, c)),
    );
  }
}
