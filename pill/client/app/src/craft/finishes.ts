// What a capsule is made of. Two parts, two materials, chosen like hardware: a turned or fluted cap, and a body of
// glass, porcelain, lacquer or metal. Quiet, deep and warm; never the logo's red, which stays the logo's.

import { lin } from "./math";
import type { V3 } from "./math";

export interface Finish {
  id: string;
  name: string;
  cap: { rgb: V3; metal: boolean; rough: number; flutes: number; depth: number; lathe: number };
  body: { rgb: V3; glass: boolean; rough: number; metal: boolean };
  /** The imprint's colour. */
  ink: V3;
  /** The two flat colours it is drawn in under 28px, and beside words (dark surface, light surface). */
  flat: { cap: string; body: string };
}

const M = {
  steel: [0.9, 0.905, 0.9] as V3,
  black: [0.075, 0.075, 0.078] as V3,
  brass: [0.86, 0.69, 0.42] as V3,
  champagne: [0.88, 0.8, 0.68] as V3,
};
const turned = (rgb: V3, rough = 0.16, lathe = 0.34) => ({ rgb, metal: true, rough, flutes: 0, depth: 0, lathe });
const fluted = (rgb: V3, rough = 0.12, flutes = 44, depth = 0.62) => ({ rgb, metal: true, rough, flutes, depth, lathe: 0.2 });
const lacquer = (hex: string, rough = 0.03) => ({ rgb: lin(hex), metal: false, rough, flutes: 0, depth: 0, lathe: 0 });
const solid = (hex: string, rough = 0.03) => ({ rgb: lin(hex), glass: false, rough, metal: false });
const clear = (rgb: V3) => ({ rgb, glass: true, rough: 0.02, metal: false });
const plate = (rgb: V3, rough = 0.2) => ({ rgb, glass: false, rough, metal: true });

const PAPER = lin("#f4f4f1");
const INK = lin("#1c1d1a");

export const FINISHES: readonly Finish[] = [
  { id: "steel", name: "Steel and glass", cap: fluted(M.steel), body: clear([0.965, 0.975, 0.97]), ink: PAPER, flat: { cap: "#c9cbc5", body: "#8f918a" } },
  { id: "porcelain", name: "Porcelain", cap: turned(M.champagne), body: solid("#efece4"), ink: INK, flat: { cap: "#b9ab93", body: "#efece4" } },
  { id: "ink", name: "Ink", cap: fluted(M.steel), body: solid("#20211e", 0.05), ink: PAPER, flat: { cap: "#6a6c64", body: "#3a3b36" } },
  { id: "moss", name: "Moss", cap: turned(M.brass), body: solid("#1f4a38"), ink: lin("#e9dfc6"), flat: { cap: "#c4a56a", body: "#2f6b52" } },
  { id: "cobalt", name: "Cobalt", cap: lacquer("#f0eee8"), body: solid("#1f3fae"), ink: PAPER, flat: { cap: "#eceae3", body: "#2f55cf" } },
  { id: "plum", name: "Plum", cap: fluted(M.champagne), body: solid("#5a1f36"), ink: lin("#f0dfd2"), flat: { cap: "#c9b594", body: "#86324f" } },
  { id: "lilac", name: "Lilac", cap: turned([0.62, 0.55, 0.86], 0.18), body: solid("#cdc3ea"), ink: lin("#2b2250"), flat: { cap: "#8d7ecb", body: "#cdc3ea" } },
  { id: "celadon", name: "Celadon", cap: turned(M.steel), body: solid("#9fc7b1"), ink: lin("#173528"), flat: { cap: "#c9cbc5", body: "#8fbfa5" } },
  { id: "butter", name: "Butter", cap: fluted(M.black, 0.12), body: solid("#ecd48a"), ink: INK, flat: { cap: "#55564f", body: "#e6cc7c" } },
];
export const finishOf = (id: string | null | undefined): Finish => FINISHES.find((f) => f.id === id) ?? FINISHES[0]!;

export { M, clear, fluted, lacquer, plate, solid, turned };
