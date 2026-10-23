import { Inject, Injectable } from "@nestjs/common";
import {
  avatarConfigSchema,
  avatarHatUnlocks,
  defaultAvatar,
  saveAvatarSchema,
  type AvatarProfile,
  type PlayerAppearance,
  type User,
} from "@island/contracts";
import { Database } from "../database.js";
import { InventoryService } from "../inventory.js";
import { ApiError } from "../errors.js";

@Injectable()
export class PhysicsAvatars {
  constructor(
    @Inject(Database) private db: Database,
    @Inject(InventoryService) private inventory: InventoryService,
  ) {}
  async read(userId: string): Promise<AvatarProfile> {
    const [stored, inventory] = await Promise.all([
      this.db.pool.query(
        "SELECT avatar, revision FROM player_avatars WHERE user_id=$1",
        [userId],
      ),
      this.inventory.read(userId),
    ]);
    const row = stored.rows[0];
    const ownedHats = avatarConfigSchema.shape.hat.options.filter(
      (h) => !avatarHatUnlocks[h] || inventory.owned[avatarHatUnlocks[h]!],
    );
    const avatar = avatarConfigSchema.parse(row?.avatar ?? defaultAvatar);
    // Removed entitlement can never be replayed by reconnecting with a saved outfit.
    if (!ownedHats.includes(avatar.hat)) avatar.hat = "none";
    return {
      avatar,
      revision: row?.revision ?? 0,
      ownedHats,
      stars: inventory.stars,
    };
  }
  async identity(user: Pick<User, "id" | "name">): Promise<PlayerAppearance> {
    const { avatar, revision } = await this.read(user.id);
    return { avatar, revision, name: user.name.slice(0, 80) || "旅人" };
  }
  async save(userId: string, body: unknown): Promise<AvatarProfile> {
    const parsed = saveAvatarSchema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(400, "INVALID_AVATAR", "请选择有效的形象、颜色和帽饰");
    if (parsed.data.accountId && parsed.data.accountId !== userId)
      throw new ApiError(
        409,
        "ACCOUNT_CHANGED",
        "账号已切换，请重新打开装扮。",
      );
    const { avatar, expectedRevision } = parsed.data;
    await this.db.transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
        `avatar:${userId}`,
      ]);
      const row = (
        await c.query("SELECT revision FROM player_avatars WHERE user_id=$1", [
          userId,
        ])
      ).rows[0];
      if ((row?.revision ?? 0) !== expectedRevision)
        throw new ApiError(
          409,
          "AVATAR_CONFLICT",
          "形象已在另一台设备更新，请重新载入后选择",
        );
      const unlock = avatarHatUnlocks[avatar.hat];
      if (
        unlock &&
        !(
          await c.query(
            "SELECT 1 FROM inventory_items WHERE user_id=$1 AND item_id=$2 AND quantity>0",
            [userId, unlock],
          )
        ).rowCount
      )
        throw new ApiError(403, "HAT_NOT_OWNED", "请先用星星兑换这件帽饰");
      await c.query(
        `INSERT INTO player_avatars(user_id,revision,avatar) VALUES($1,1,$2)
        ON CONFLICT(user_id) DO UPDATE SET revision=player_avatars.revision+1,avatar=excluded.avatar,updated_at=now()`,
        [userId, JSON.stringify(avatar)],
      );
      await c.query("SELECT pg_notify('island_access_changed',$1)", [
        JSON.stringify({ kind: "avatar", id: userId }),
      ]);
    });
    return this.read(userId);
  }
}
