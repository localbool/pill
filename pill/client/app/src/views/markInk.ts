// A brand's mark where it does not stand off the page. Many brands pick a green, a sky blue or a yellow for a dark page
// or a filled tile, and it is all but lost on Light's paper (WhatsApp's is 1.6:1 there). Such a mark is drawn a step
// deeper, or lighter on a dark page, by the least that reads: its lightness alone moves, so its hue stays the brand's
// (as a member's accent is drawn, `resolveAccent`). Its colours move together, so a mark of two keeps their step. One
// with any colour that reads, or in the text's own, is drawn as its brand has it. Pure: no page, no signals.

import { contrast, fromLch, luminance, oklch } from "../appearance/color";
import type { Hex } from "../appearance/types";
import type { PluginIconDef } from "../settings/integrations/iconParse";

/** The least a shape stands off what is under it to be read (WCAG 1.4.11), as an accent's fill does. */
export const MARK_LEAST = 3;

/** A paint as `#RRGGBB`; null for none, the text's own colour or one written another way, which is left as it is. */
function solid(paint: string | undefined): Hex | null {
  if (!paint) return null;
  if (/^#[0-9a-f]{6}$/i.test(paint)) return paint;
  return /^#[0-9a-f]{3}$/i.test(paint) ? `#${[...paint.slice(1)].map((c) => c + c).join("")}` : null;
}

/** The colours a mark is seen by; none where the text's own is one of them. A wash (under half) is not what it is seen by. */
function seen(def: PluginIconDef): Hex[] {
  const out = new Set<Hex>();
  for (const [, own] of def.nodes) {
    const a: Readonly<Record<string, string>> = { ...def.attrs, ...own };
    for (const [paint, wash] of [[a.fill, a["fill-opacity"]], [a.stroke, a["stroke-opacity"]]]) {
      if (Number(wash ?? 1) < 0.5) continue;
      if (paint === "currentColor") return [];
      const c = solid(paint);
      if (c) out.add(c);
    }
  }
  return [...out];
}

/** Lightness is moved in steps of this many to the whole. */
const STEPS = 400;
const kept = new WeakMap<PluginIconDef, Map<string, PluginIconDef>>();

/** `def` as it is drawn on every one of `grounds` (the first is the page's own): itself wherever it reads there. */
export function markOn(def: PluginIconDef, grounds: readonly Hex[]): PluginIconDef {
  const page = grounds[0];
  if (!page) return def;
  const key = grounds.join();
  const was = kept.get(def)?.get(key);
  if (was) return was;
  const under = luminance(page);
  const light = under > 0.18;
  // What is cut out of a mark in the page's own tone (a white glyph on a green disc, on paper) stays as it is.
  const moves = (c: Hex) => (light ? luminance(c) < under : luminance(c) > under);
  const colours = seen(def);
  const best = (at: (c: Hex) => Hex) => Math.max(...colours.map((c) => Math.min(...grounds.map((g) => contrast(at(c), g)))));
  const moved = (by: number) => (c: Hex): Hex => {
    if (!moves(c)) return c;
    const [L, C, H] = oklch(c);
    return fromLch(L + ((light ? -1 : 1) * by) / STEPS, C, H);
  };
  let drawn = def;
  if (colours.some(moves) && best((c) => c) < MARK_LEAST) {
    let lo = 0;
    let hi = STEPS;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (best(moved(mid)) < MARK_LEAST) lo = mid;
      else hi = mid;
    }
    const to = moved(hi);
    const paint = (a: Readonly<Record<string, string>>): Record<string, string> => {
      const out = { ...a };
      for (const k of ["fill", "stroke"]) {
        const c = solid(a[k]);
        if (c) out[k] = to(c);
      }
      return out;
    };
    drawn = { ...def, attrs: paint(def.attrs), nodes: def.nodes.map(([shape, a]) => [shape, paint(a)] as const) };
  }
  const held = kept.get(def) ?? new Map<string, PluginIconDef>();
  // A member trying themes on leaves one behind for each: only the last few are worth keeping.
  if (held.size >= 8) held.clear();
  held.set(key, drawn);
  kept.set(def, held);
  return drawn;
}
