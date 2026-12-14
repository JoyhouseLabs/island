import {
  reviewedActivities,
  activityRequirements,
  type Lesson,
} from "@island/contracts";
import { ApiError } from "../core/errors.js";
export function missingPlugins(capabilities: readonly string[]) {
  const selected = new Set(
    (process.env.ISLAND_ACTIVITY_PLUGINS ?? "").split(",").map((v) => v.trim()),
  );
  return reviewedActivities
    .filter(
      (p) => capabilities.includes(p.capability) && !selected.has(p.capability),
    )
    .map((p) => p.capability);
}
export function requirePlugins(capabilities: readonly string[]) {
  const missing = missingPlugins(capabilities);
  if (missing.length)
    throw new ApiError(
      409,
      "ACTIVITY_DISABLED",
      "本站未启用实验 " + missing.join("、") + "。已有学习记录保留。",
    );
}
export function requireLessonPlugins(lesson: Lesson) {
  requirePlugins(activityRequirements([lesson]));
}
