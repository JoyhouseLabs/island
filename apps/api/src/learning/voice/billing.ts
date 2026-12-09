import { createHash, randomUUID } from "node:crypto";
import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import type { PoolClient } from "@island/database";
import type { VoiceAdminSettings, VoiceFamily, VoiceQuote, VoiceTarget, VoiceTurn } from "@island/contracts";
import { ApiError } from "../../core/errors.js";
import { Database } from "../../core/database.js";
import { lockShop } from "../../payments/shop.js";
import { availableCredits } from "../../payments/voice-holds.js";

type TurnRow = {
  id: string;
  receipt: string;
  request_hash: string;
  source: VoiceTarget["kind"];
  price: number;
  state: VoiceTurn["state"];
  input_text: string | null;
  reply_text: string | null;
  has_audio: boolean;
  message: string | null;
  active: boolean;
  fresh: boolean;
};
const resultColumns = `id,receipt,request_hash,source,price,state,message,input_text,reply_text,
  audio IS NOT NULL AS has_audio,hold_until>now() AS active,result_until>now() AS fresh`;
const defaultFamily: VoiceFamily = { enabled: true, dailyLimit: null };
const unavailable = () => new ApiError(503, "VOICE_UNAVAILABLE", "语音聊天暂时关闭，可以先打字。");

function result(row: TurnRow): VoiceTurn {
  const expired = row.state === "processing" && !row.active;
  return {
    id: row.id,
    state: expired ? "failed" : row.state,
    credits: row.state === "charged" ? row.price : 0,
    transcript: row.fresh ? row.input_text : null,
    reply: row.fresh ? row.reply_text : null,
    hasAudio: !!row.fresh && row.has_audio,
    message: expired ? "这一轮已超时，未扣费。" : row.message,
  };
}

@Injectable()
export class VoiceBilling implements OnModuleDestroy {
  private readonly cleanup = setInterval(() => {
    void this.db.pool.query(`WITH expired AS (
      UPDATE voice_chat_turns SET state='failed',message='这一轮已超时，未扣费。'
      WHERE state='processing' AND hold_until <= now()
    ) UPDATE voice_chat_turns
      SET input_text=NULL, reply_text=NULL, audio=NULL, result_until=NULL
      WHERE result_until <= now()`).catch(() => { /* Try again on the next interval. */ });
  }, 60_000).unref();

  constructor(@Inject(Database) private readonly db: Database) {}

  onModuleDestroy() {
    clearInterval(this.cleanup);
  }

  private async settings(client: Pick<PoolClient, "query">, lock = "") {
    const { rows } = await client.query<VoiceAdminSettings>(
      `SELECT enabled,price,daily_limit AS "dailyLimit",version,
       updated_at AS "updatedAt",updated_by AS "updatedBy" FROM voice_chat_settings ${lock}`,
    );
    return rows[0]!;
  }

  adminSettings() {
    return this.settings(this.db.pool);
  }

  async updateSettings(userId: string, next: Omit<VoiceAdminSettings, "updatedAt" | "updatedBy">) {
    return this.db.transaction(async (client) => {
      const previous = await this.settings(client, "FOR UPDATE");
      if (previous.version !== next.version)
        throw new ApiError(409, "VOICE_SETTINGS_CHANGED", "设置已被更新，请重新读取后再保存。");
      if (previous.enabled === next.enabled && previous.price === next.price &&
          previous.dailyLimit === next.dailyLimit)
        return previous;
      const updated = { enabled: next.enabled, price: next.price, dailyLimit: next.dailyLimit };
      await client.query(
        `UPDATE voice_chat_settings
         SET enabled=$1, price=$2, daily_limit=$3, version=version+1, updated_at=now(), updated_by=$4`,
        [updated.enabled, updated.price, updated.dailyLimit, userId],
      );
      await client.query(
        "INSERT INTO voice_chat_settings_history(version,changed_by,previous,next) VALUES($1,$2,$3,$4)",
        [previous.version + 1, userId, JSON.stringify(previous), JSON.stringify(updated)],
      );
      return this.settings(client);
    });
  }

  private async family(client: PoolClient, userId: string) {
    const { rows } = await client.query<VoiceFamily>(
      'SELECT enabled,daily_limit AS "dailyLimit" FROM voice_chat_family WHERE user_id=$1',
      [userId],
    );
    return rows[0] ?? defaultFamily;
  }

  async updateFamily(userId: string, token: string, next: VoiceFamily) {
    return this.db.transaction(async (client) => {
      await lockShop(client, userId);
      const prior = await this.family(client, userId);
      const raises = (next.dailyLimit ?? Infinity) > (prior.dailyLimit ?? Infinity);
      if ((!prior.enabled && next.enabled) || raises) {
        const sessionHash = createHash("sha256").update(token).digest("hex");
        const { rowCount } = await client.query(
          `SELECT 1 FROM sessions s JOIN voice_chat_family f ON f.user_id=s.user_id
           WHERE s.user_id=$1 AND s.token_hash=$2 AND s.expires_at>now()
             AND s.issued_at>f.updated_at AND s.issued_at>now()-interval '10 minutes'`,
          [userId, sessionHash],
        );
        if (!rowCount)
          throw new ApiError(403, "VOICE_REAUTH_REQUIRED", "请家长重新登录该账号，再调整语音额度。");
      }
      if (next.enabled === prior.enabled && next.dailyLimit === prior.dailyLimit) return prior;
      await client.query(
        `INSERT INTO voice_chat_family(user_id,enabled,daily_limit) VALUES($1,$2,$3)
         ON CONFLICT(user_id) DO UPDATE SET enabled=EXCLUDED.enabled,
         daily_limit=EXCLUDED.daily_limit,updated_at=clock_timestamp()`,
        [userId, next.enabled, next.dailyLimit],
      );
      return next;
    });
  }

  private async budget(client: PoolClient, userId: string, global: VoiceAdminSettings) {
    const family = await this.family(client, userId);
    const dailyLimit = Math.min(global.dailyLimit, family.dailyLimit ?? global.dailyLimit);
    const balance = await availableCredits(client, userId);
    const { rows } = await client.query<{ used: number; busy: boolean }>(
      `SELECT COALESCE(sum(price) FILTER (WHERE
         billing_day=(now() AT TIME ZONE 'Asia/Shanghai')::date AND
         (state='charged' OR (state='processing' AND hold_until>now()))),0)::int AS used,
       COALESCE(bool_or(state='processing' AND hold_until>now()),false) AS busy
       FROM voice_chat_turns WHERE user_id=$1 AND
         (billing_day=(now() AT TIME ZONE 'Asia/Shanghai')::date OR
          (state='processing' AND hold_until>now()))`,
      [userId],
    );
    return { family, dailyLimit, balance, remainingToday: Math.max(0, dailyLimit - rows[0]!.used), busy: rows[0]!.busy };
  }

  async quote(userId: string, available: boolean): Promise<VoiceQuote> {
    return this.db.transaction(async (client) => {
      await lockShop(client, userId);
      const global = await this.settings(client);
      const { busy: _busy, ...budget } = await this.budget(client, userId, global);
      return {
        ...budget, accountId: userId, available,
        enabled: global.enabled && budget.family.enabled,
        price: global.price, version: global.version,
      };
    });
  }

  async get(userId: string, id: string) {
    const { rows } = await this.db.pool.query<TurnRow>(
      `SELECT ${resultColumns} FROM voice_chat_turns WHERE user_id=$1 AND id=$2`, [userId, id],
    );
    if (!rows[0]) throw new ApiError(404, "VOICE_TURN_NOT_FOUND", "未找到这一轮语音。");
    return result(rows[0]);
  }

  async audio(userId: string, id: string) {
    const { rows } = await this.db.pool.query<{ audio: Buffer }>(
      "SELECT audio FROM voice_chat_turns WHERE user_id=$1 AND id=$2 AND result_until>now() AND audio IS NOT NULL",
      [userId, id],
    );
    if (!rows[0]) throw new ApiError(404, "VOICE_AUDIO_EXPIRED", "这段语音已过期。");
    return rows[0].audio;
  }

  async reserve(userId: string, id: string, source: VoiceTarget["kind"], requestHash: string, version: number, ready: boolean) {
    return this.db.transaction(async (client) => {
      await lockShop(client, userId);
      const { rows } = await client.query<TurnRow>(
        `SELECT ${resultColumns} FROM voice_chat_turns WHERE user_id=$1 AND id=$2`, [userId, id],
      );
      const prior = rows[0];
      if (prior) {
        if (prior.request_hash !== requestHash)
          throw new ApiError(409, "VOICE_ID_MISMATCH", "该编号已经用于另一轮语音。");
        return { prior: result(prior) };
      }
      const global = await this.settings(client, "FOR SHARE");
      const budget = await this.budget(client, userId, global);
      if (!ready || !global.enabled || !budget.family.enabled) throw unavailable();
      if (global.version !== version)
        throw new ApiError(409, "VOICE_PRICE_CHANGED", "语音设置已更新，请确认当前价格后再发送。");
      if (budget.busy)
        throw new ApiError(409, "VOICE_BUSY", "有一轮语音正在处理，请稍等。");
      if (budget.balance < global.price)
        throw new ApiError(422, "NOT_ENOUGH_CREDITS", "可用 Credit 不足，可以先打字。");
      if (budget.remainingToday < global.price)
        throw new ApiError(422, "VOICE_DAILY_LIMIT", "今天的语音额度已用完，可以先打字。");
      const receipt = randomUUID();
      await client.query(
        `INSERT INTO voice_chat_turns(user_id,id,receipt,request_hash,source,price,state)
         VALUES($1,$2,$3,$4,$5,$6,'processing')`,
        [userId, id, receipt, requestHash, source, global.price],
      );
      return { receipt };
    });
  }

  async finish(userId: string, id: string, output: {
    state: "charged" | "text" | "failed" | "cancelled";
    transcript?: string; reply?: string; audio?: Buffer; message?: string;
  }) {
    return this.db.transaction(async (client) => {
      await lockShop(client, userId);
      const { rows } = await client.query<TurnRow>(
        `SELECT ${resultColumns} FROM voice_chat_turns WHERE user_id=$1 AND id=$2 FOR UPDATE`, [userId, id],
      );
      const row = rows[0];
      if (!row) throw new ApiError(404, "VOICE_TURN_NOT_FOUND", "未找到这一轮语音。");
      if (row.state !== "processing" || !row.active) return { won: false, turn: result(row) };
      if (output.state === "charged") {
        const { rows: wallets } = await client.query<{ credits: number }>(
          "UPDATE credit_wallets SET credits=credits-$2 WHERE user_id=$1 AND credits >= $2 RETURNING credits",
          [userId, row.price],
        );
        if (!wallets[0]) throw new Error("Reserved voice credits missing");
        await client.query(
          `INSERT INTO credit_ledger(id,user_id,kind,reference,delta,balance_after,description)
           VALUES($1,$2,'voice_chat',$3,$4,$5,$6)`,
          [randomUUID(), userId, row.receipt, -row.price, wallets[0].credits,
            row.source === "tutor" ? "语音聊天 · 小墨老师" : "语音聊天 · 动物伙伴"],
        );
      }
      const updated = await client.query<TurnRow>(
        `UPDATE voice_chat_turns SET state=$3,input_text=$4,reply_text=$5,audio=$6,message=$7,
           result_until=CASE WHEN $5::text IS NULL THEN NULL ELSE now()+interval '15 minutes' END
         WHERE user_id=$1 AND id=$2 RETURNING ${resultColumns}`,
        [userId, id, output.state, output.transcript ?? null, output.reply ?? null, output.audio ?? null, output.message ?? null],
      );
      return { won: true, turn: result(updated.rows[0]!) };
    });
  }
}
