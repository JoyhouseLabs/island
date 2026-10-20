import type { SubSceneId } from "@island/contracts";
import { random } from "./random.js";

/** The six forageable things scattered around the island. */
export type ForageKind =
  | "petal"
  | "pinecone"
  | "mushroom"
  | "shell"
  | "pebble"
  | "mote";

export const forageCatalog: {
  kind: ForageKind;
  name: string;
  color: string;
  note: string;
}[] = [
  { kind: "petal", name: "花瓣", color: "#e8a7b8", note: "风把它从花圃里带出来。" },
  { kind: "pinecone", name: "松果", color: "#8a6238", note: "树下捡到的小塔。" },
  { kind: "mushroom", name: "蘑菇", color: "#c96f5a", note: "森林里悄悄撑起的小伞。" },
  { kind: "shell", name: "贝壳", color: "#efe3cf", note: "海浪送来的礼物。" },
  { kind: "pebble", name: "鹅卵石", color: "#9aa3a0", note: "被水磨圆的小石头。" },
  { kind: "mote", name: "萤光", color: "#bfe3c8", note: "星光落在草尖上的一点亮。" },
];

export type ForageSpot = { id: string; kind: ForageKind; x: number; z: number };

/** Which kinds appear where, and the patch of ground they scatter over. */
const zones: Record<
  string,
  { cx: number; cz: number; rx: number; rz: number; kinds: ForageKind[] }
> = {
  island: { cx: 0, cz: 16, rx: 104, rz: 78, kinds: ["petal", "pinecone", "pebble"] },
  garden: { cx: 0, cz: 0, rx: 30, rz: 25, kinds: ["petal"] },
  home: { cx: 0, cz: 2, rx: 24, rz: 18, kinds: ["petal"] },
  meadow: { cx: 0, cz: 0, rx: 38, rz: 30, kinds: ["petal", "pebble"] },
  forest: { cx: 0, cz: 0, rx: 34, rz: 30, kinds: ["pinecone", "mushroom"] },
  library: { cx: 0, cz: 0, rx: 22, rz: 17, kinds: ["petal"] },
  pond: { cx: 0, cz: 0, rx: 24, rz: 18, kinds: ["pebble"] },
  lab: { cx: 0, cz: 0, rx: 22, rz: 16, kinds: ["pebble"] },
  nursery: { cx: 0, cz: 0, rx: 24, rz: 20, kinds: ["pinecone"] },
  mountain: { cx: 0, cz: -4, rx: 30, rz: 22, kinds: ["pebble"] },
  starlight: { cx: 0, cz: 0, rx: 32, rz: 26, kinds: ["mote"] },
  beach: { cx: 0, cz: 0, rx: 34, rz: 24, kinds: ["shell"] },
};

function hashString(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Deterministic forage layout for one scene: same world seed always shows
 * the same little treasures. Unwalkable spots are simply skipped by the
 * caller — the world has plenty more.
 */
export function forageSpots(
  scene: "island" | SubSceneId | (string & {}),
  seed: number,
  size = 60,
): ForageSpot[] {
  const zone = zones[scene] ?? {
    cx: 0,
    cz: 0,
    rx: size / 2 - 6,
    rz: size / 2 - 6,
    kinds: ["petal", "pinecone"] as ForageKind[],
  };
  const rng = random((seed ^ hashString(String(scene))) >>> 0);
  const count = 4 + Math.floor(rng() * 3);
  return Array.from({ length: count }, (_, i) => {
    const kind = zone.kinds[Math.floor(rng() * zone.kinds.length)]!;
    const angle = rng() * Math.PI * 2,
      reach = Math.sqrt(rng());
    return {
      id: `${scene}-${i}`,
      kind,
      x: Math.max(-155, Math.min(155, zone.cx + Math.cos(angle) * reach * zone.rx)),
      z: Math.max(-130, Math.min(130, zone.cz + Math.sin(angle) * reach * zone.rz)),
    };
  });
}
