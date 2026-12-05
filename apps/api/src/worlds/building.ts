import { Controller, Get } from "@nestjs/common";
import {
  BUILDING_CAPABILITIES,
  buildingBudgets,
  deviceDefinitions,
  islandGrid, libraryGrid, hasBlockForms, hasBuildingDoors,
  playerBody,
  type WorldSnapshot,
} from "@island/contracts";
import { hasBuilding, validateBuilding } from "@island/world-core";
import type { PoolClient } from "@island/database";
import { ApiError } from "../core/errors.js";
import { featuresEnabled } from "../core/features.js";
export const buildingEnabled = () => process.env.BUILDING_ENABLED === "true";
export const islandBuildingEnabled = () => buildingEnabled() && process.env.ISLAND_BUILDING_ENABLED === "true";
export function requireBuilding() {
  if (!buildingEnabled())
    throw new ApiError(403, "FEATURE_DISABLED", "建造功能尚未开放。");
}
export function checkBuildingClient(body: unknown, current: WorldSnapshot) {
  const caps =
    body && typeof body === "object" && "capabilities" in body
      ? body.capabilities
      : null;
  const enabled =
    Array.isArray(caps) && BUILDING_CAPABILITIES.every((v) => caps.includes(v));
  if (hasBuildingDoors(current.construction) && !(Array.isArray(caps) && caps.includes("buildingDoorsV1")))
    throw new ApiError(409, "CLIENT_UPGRADE_REQUIRED", "这座建筑有木门，请更新客户端后再保存。");
  if (hasBlockForms(current.construction) && !(Array.isArray(caps) && caps.includes("blockFormsV1")))
    throw new ApiError(409, "CLIENT_UPGRADE_REQUIRED", "这座建筑使用了半砖或楼梯，请更新客户端后再保存。");
  if (hasBuilding(current) && !enabled)
    throw new ApiError(
      409,
      "CLIENT_UPGRADE_REQUIRED",
      "这个房间使用了新版建造功能，请更新客户端；本地草稿仍可导出。",
    );
  return enabled;
}
export async function syncLayoutContent(
  c: PoolClient,
  worldId: string,
  owner: string,
  before: WorldSnapshot,
  after: WorldSnapshot,
) {
  const error = validateBuilding(after, before);
  if (error) throw new ApiError(422, "INVALID_PLACEMENT", error);
  const ids = new Set<string>();
  let changed = (before.devices ?? []).some(
    (d) => !after.devices?.some((a) => a.id === d.id),
  );
  for (const d of after.devices ?? []) {
    if (d.payload.kind === "bookshelf") {
      if (ids.has(d.payload.collectionId))
        throw new ApiError(
          422,
          "INVALID_COLLECTION",
          "每个书架需要独立的内容集合。",
        );
      ids.add(d.payload.collectionId);
      const existing = (
        await c.query(
          "SELECT scene_world_id FROM scene_collections WHERE id=$1",
          [d.payload.collectionId],
        )
      ).rows[0];
      if (existing && existing.scene_world_id !== worldId)
        throw new ApiError(403, "FORBIDDEN", "不能引用其他房间的书架。");
      if (!existing)
        await c.query(
          "INSERT INTO scene_collections(id,scene_world_id) VALUES($1,$2)",
          [d.payload.collectionId, worldId],
        );
    }
    if (d.payload.kind === "displayCase" && d.payload.itemRef) {
      const prior = before.devices?.find((a) => a.id === d.id);
      if (JSON.stringify(prior?.payload) !== JSON.stringify(d.payload)) {
        const owned = (
          await c.query(
            "SELECT quantity FROM inventory_items WHERE user_id=$1 AND item_id=$2 FOR SHARE",
            [owner, d.payload.itemRef.itemId],
          )
        ).rows[0];
        if (!owned || owned.quantity <= 0)
          throw new ApiError(
            403,
            "ITEM_NOT_OWNED",
            "只能展示自己背包中已有的物品。",
          );
      }
    }
    if (
      JSON.stringify(before.devices?.find((a) => a.id === d.id)) !==
      JSON.stringify(d)
    )
      changed = true;
  }
  // Removing a bookshelf instance must not physically remove its documents.
  if (changed)
    await c.query(
      `INSERT INTO scene_content_state(scene_world_id,content_revision) VALUES($1,1)
  ON CONFLICT(scene_world_id) DO UPDATE SET content_revision=scene_content_state.content_revision+1`,
      [worldId],
    );
}
@Controller("capabilities")
export class CapabilitiesController {
  @Get() read() {
    return {
      building: buildingEnabled(),
      islandBuilding: islandBuildingEnabled(),
      grids: [libraryGrid, islandGrid],
      protocols: [...BUILDING_CAPABILITIES, "buildingDoorsV1", "blockFormsV1"],
      definitions: deviceDefinitions,
      grid: libraryGrid,
      player: playerBody,
      budgets: buildingBudgets,
      features: featuresEnabled(),
    };
  }
}
