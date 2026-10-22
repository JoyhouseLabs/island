import { createHash } from "node:crypto";
import {
  saveExplorationSchema,
  type ExplorationRecord,
} from "@island/contracts";
import { Database } from "./database.js";
import { ApiError } from "./errors.js";
// Table names come only from these two internal storage domains.
type ExplorationTable = "world_explorations" | "physics_explorations";
export async function readExploration(
  db: Database,
  table: ExplorationTable,
  id: string,
): Promise<ExplorationRecord> {
  const row = (
    await db.pool.query(`SELECT * FROM ${table} WHERE world_id=$1`, [id])
  ).rows[0];
  return row
    ? {
        revision: row.revision,
        state: row.state,
        mutationId: row.mutation_id,
      }
    : { revision: 0, state: null, mutationId: null };
}
export async function saveExploration(
  db: Database,
  table: ExplorationTable,
  id: string,
  seed: number,
  body: unknown,
): Promise<ExplorationRecord> {
  const parsed = saveExplorationSchema.safeParse(body);
  if (!parsed.success || parsed.data.state.seed !== seed)
    throw new ApiError(
      400,
      "INVALID_EXPLORATION",
      "探索进度的版本、种子或坐标无效。",
    );
  const request = parsed.data,
    hash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
  return db.transaction(async (c) => {
    await c.query(
      `INSERT INTO ${table}(world_id) VALUES($1) ON CONFLICT DO NOTHING`,
      [id],
    );
    const current = (
      await c.query(`SELECT * FROM ${table} WHERE world_id=$1 FOR UPDATE`, [id])
    ).rows[0];
    if (current.mutation_id === request.mutationId) {
      if (current.request_hash !== hash)
        throw new ApiError(
          409,
          "EXPLORATION_REPLAY_MISMATCH",
          "保存请求编号已被使用。",
        );
      return {
        revision: current.revision,
        state: current.state,
        mutationId: current.mutation_id,
      };
    }
    if (current.revision !== request.revision)
      throw new ApiError(
        409,
        "EXPLORATION_CONFLICT",
        "另一台设备更新了探索进度，本机记录已保留。",
      );
    const state = {
      ...request.state,
      discoveries: [...new Set(request.state.discoveries)],
      explored: [
        ...new Map(
          request.state.explored.map((p) => [`${p.x},${p.z}`, p]),
        ).values(),
      ],
    };
    const row = (
      await c.query(
        `UPDATE ${table} SET revision=revision+1,state=$2,mutation_id=$3,request_hash=$4,updated_at=now() WHERE world_id=$1 RETURNING *`,
        [id, JSON.stringify(state), request.mutationId, hash],
      )
    ).rows[0];
    return {
      revision: row.revision,
      state: row.state,
      mutationId: row.mutation_id,
    };
  });
}
