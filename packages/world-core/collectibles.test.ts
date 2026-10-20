import { describe, expect, it } from "vitest";
import { forageCatalog, forageSpots } from "./src/index";
import { subSceneIds } from "@island/contracts";

describe("forageSpots", () => {
  it("is deterministic per scene and seed", () => {
    expect(forageSpots("forest", 20261018)).toEqual(forageSpots("forest", 20261018));
    expect(forageSpots("forest", 1)).not.toEqual(forageSpots("forest", 2));
  });
  it("scatters 4–6 spots inside the scene bounds for every scene", () => {
    for (const scene of ["island", ...subSceneIds]) {
      const spots = forageSpots(scene, 42);
      expect(spots.length).toBeGreaterThanOrEqual(4);
      expect(spots.length).toBeLessThanOrEqual(6);
      for (const s of spots) {
        expect(Math.abs(s.x)).toBeLessThanOrEqual(155);
        expect(Math.abs(s.z)).toBeLessThanOrEqual(130);
      }
    }
  });
  it("only offers kinds from the catalog", () => {
    const kinds = new Set(forageCatalog.map((c) => c.kind));
    for (const s of forageSpots("island", 7))
      expect(kinds.has(s.kind)).toBe(true);
  });
  it("gives places a ring inside their ground size", () => {
    const spots = forageSpots("place-moon-valley", 9, 60);
    expect(spots.length).toBeGreaterThanOrEqual(4);
    for (const s of spots) {
      expect(Math.hypot(s.x, s.z)).toBeLessThanOrEqual(24 + 0.5);
    }
  });
});
