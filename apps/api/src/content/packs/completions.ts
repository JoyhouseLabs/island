import type { PoolClient } from "@island/database";
import { lockJournal, recordSeen } from "../journal.js";
import { ApiError } from "../../core/errors.js";

// The caller already holds the parent pack lock. Serializing on the same
// journal before counting avoids missing concurrent finishes on different lessons.
export async function finishMap(c: PoolClient, user: string, release: string) {
  await lockJournal(c, user);
  await c.query(
    `INSERT INTO pack_completions(user_id,release_id)
 SELECT $1,$2 WHERE EXISTS (SELECT 1 FROM pack_release_places WHERE release_id=$2 AND entry)
 AND EXISTS (SELECT 1 FROM enabled_pack_lessons WHERE user_id=$1 AND release_id=$2)
 AND NOT EXISTS (
   SELECT 1 FROM pack_release_lessons m WHERE m.release_id=$2 AND NOT EXISTS (
     SELECT 1 FROM learning_sessions s WHERE s.user_id=$1 AND s.lesson_id=m.item_id
       AND s.lesson_version=m.item_version AND s.status='completed'
   )
 ) ON CONFLICT DO NOTHING`,
    [user, release],
  );
  const pending = await c.query(
    "SELECT 1 FROM pack_completions WHERE user_id=$1 AND release_id=$2 AND journaled_at IS NULL",
    [user, release],
  );
  if (pending.rowCount) await grantMapBadge(c, user, release);
}

export async function grantMapBadge(
  c: PoolClient,
  user: string,
  release: string,
) {
  await lockJournal(c, user);
  const fact = await c.query(
    "SELECT journaled_at FROM pack_completions WHERE user_id=$1 AND release_id=$2",
    [user, release],
  );
  if (!fact.rowCount)
    throw new ApiError(404, "NO_COMPLETION", "还没有整张地图的完成记录。");
  if (!fact.rows[0].journaled_at) {
    await recordSeen(c, user, { type: "study.pack" });
    const granted = await c.query(
      `UPDATE pack_completions SET journaled_at=now() WHERE user_id=$1 AND journaled_at IS NULL AND EXISTS (
        SELECT 1 FROM growth_journals g WHERE g.user_id=$1 AND g.done->>'badge-map'='true'
   )`,
      [user],
    );
    return { granted: !!granted.rowCount };
  }
  return { granted: true };
}
