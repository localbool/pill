// Pill Pal traits: the part graph, cuteness rules and hashing of the approved Pill Pal Studio
// (data.js, final canon 2026-11-28: Ink Vinyl, Crown Halo; six harnesses since Pi), typed, plus how
// pill.dev keys a bot: every slot hashed from (role, handle, hue), the body colour drawn from
// the Ink Vinyl hues nearest the agent's own hue. Pure: the tests import it in node.

import { harnessMark } from "./icons";
import type { HarnessId } from "./icons";

export interface Combo {
  hero?: "hive" | "workhorse";
  colour: string;
  head: string;
  eyewear: string;
  face: string;
  acc: string;
  finish: string;
  shape: string;
  seam: string;
  accent: string;
}
type SlotKey = Exclude<keyof Combo, "hero">;
interface Option { id: string; name: string; w: number }
interface Slot { key: SlotKey; name: string; options: Option[] }

export const HEROES: Record<"hive" | "workhorse", { id: string; name: string; hex: string; traits: Omit<Combo, "colour" | "hero"> }> = {
  hive: {
    id: 'hive', name: 'Hive', hex: '#EA2A18',
    traits: { head: 'crown', eyewear: 'none', face: 'beans', acc: 'none', finish: 'solid', shape: 'classic', seam: 'brass', accent: 'gold' },
  },
  workhorse: {
    id: 'workhorse', name: 'Workhorse', hex: '#C47A3A',
    traits: { head: 'hardhat', eyewear: 'none', face: 'happy', acc: 'pouch', finish: 'band', shape: 'chubby', seam: 'graphite', accent: 'ink' },
  },
};

// 24 Ink Vinyl body hues. `dark` (relative luminance under ~0.155) drives seam-contrast rules.
export const COLOURS: Array<{ id: string; name: string; hex: string; dark?: boolean }> = [
  { id: 'cobalt', name: 'Cobalt', hex: '#2F5BD3', dark: true },
  { id: 'sage', name: 'Sage', hex: '#8FAE86' },
  { id: 'tangerine', name: 'Tangerine', hex: '#F28C34' },
  { id: 'violet', name: 'Violet', hex: '#8A63D2' },
  { id: 'teal', name: 'Teal', hex: '#1E9C9A' },
  { id: 'butter', name: 'Butter', hex: '#F3D46B' },
  { id: 'coral', name: 'Coral', hex: '#F47F72' },
  { id: 'plum', name: 'Plum', hex: '#7B3F6E', dark: true },
  { id: 'mint', name: 'Mint', hex: '#8FDCC0' },
  { id: 'slate', name: 'Slate', hex: '#5E6B78', dark: true },
  { id: 'indigo', name: 'Indigo', hex: '#3B4296', dark: true },
  { id: 'ochre', name: 'Ochre', hex: '#C99A2E' },
  { id: 'rose', name: 'Rose', hex: '#E58FA8' },
  { id: 'moss', name: 'Moss', hex: '#6E8240' },
  { id: 'sky', name: 'Sky', hex: '#7FBDF0' },
  { id: 'espresso', name: 'Espresso', hex: '#4A3328', dark: true },
  { id: 'crimson', name: 'Crimson', hex: '#C8323C', dark: true },
  { id: 'terracotta', name: 'Terracotta', hex: '#C9653F' },
  { id: 'jade', name: 'Jade', hex: '#3FA36B' },
  { id: 'cerulean', name: 'Cerulean', hex: '#2B8FD6' },
  { id: 'lavender', name: 'Lavender', hex: '#B7A3E8' },
  { id: 'marigold', name: 'Marigold', hex: '#F5A524' },
  { id: 'forest', name: 'Forest', hex: '#2F5D46', dark: true },
  { id: 'aqua', name: 'Aqua', hex: '#5CC8D8' },
];

// Harmonic accent modes for headwear, eyewear frames and body accessories.
export const ACCENTS: Array<{ id: string; name: string }> = [
  { id: 'comp', name: 'Complement' }, { id: 'split-warm', name: 'Split warm' }, { id: 'split-cool', name: 'Split cool' },
  { id: 'cream', name: 'Cream' }, { id: 'ink', name: 'Ink' }, { id: 'gold', name: 'Gold' },
  { id: 'coral', name: 'Coral' }, { id: 'mint', name: 'Mint' },
];

const o = (id: string, name: string, w = 1): Option => ({ id, name, w });

export const SLOTS: Slot[] = [
  { key: 'colour', name: 'Colour', options: COLOURS.map((c) => o(c.id, c.name)) },
  {
    key: 'head', name: 'Headwear', options: [
      o('none', 'None'), o('beanie', 'Ribbed beanie'), o('headphones', 'Studio headphones'), o('hardhat', 'Mini hard hat'),
      o('sprout', 'Sprout leaf'), o('beret', 'Beret'), o('visorcap', 'Visor cap'), o('antennae', 'Dual antennae'),
      o('ears', 'Stub ears'), o('chef', 'Chef toque'), o('wizard', 'Wizard cone'), o('halo', 'Halo ring'), o('crown', 'Gold crown'),
    ],
  },
  {
    key: 'eyewear', name: 'Eyewear', options: [
      o('none', 'None', 1.5), o('round', 'Round specs'), o('scholar', 'Scholar frames'), o('goggles', 'Forehead goggles'),
      o('visor', 'Tinted visor'), o('monocle', 'Monocle'), o('hex', 'Hex frames'),
    ],
  },
  {
    key: 'face', name: 'Expression', options: [
      o('beans', 'Glossy beans', 1.4), o('happy', 'Happy arcs'), o('curious', 'Curious brows'), o('focused', 'Focused'),
      o('wink', 'Wink'), o('sleepy', 'Calm sleepy'), o('bright', 'Bright wide'), o('catsmile', 'Cat smile'), o('neutral', 'Neutral'),
    ],
  },
  {
    key: 'acc', name: 'Body', options: [
      o('none', 'None', 1.4), o('scarf', 'Knit scarf'), o('bowtie', 'Bow tie'), o('jetpack', 'Mini jetpack'),
      o('capelet', 'Capelet'), o('pouch', 'Utility pouch'), o('lanyard', 'Lanyard'), o('collar', 'Shoulder collar'),
    ],
  },
  {
    key: 'finish', name: 'Finish', options: [
      o('solid', 'Solid', 1.6), o('stripe', 'Racing stripe'), o('band', 'Waist band'), o('dipped', 'Dipped two-tone'),
      o('dots', 'Micro-dot band'), o('diagonal', 'Candy diagonal'), o('ringer', 'Ringer pinstripes'),
    ],
  },
  {
    key: 'shape', name: 'Silhouette', options: [
      o('classic', 'Classic', 1.4), o('chubby', 'Compact chubby'), o('sleek', 'Tall sleek'), o('jaunty', 'Jaunty tilt'),
    ],
  },
  {
    key: 'seam', name: 'Seam ring', options: [
      o('graphite', 'Graphite'), o('brass', 'Brushed brass'), o('chrome', 'Chrome'), o('enamel', 'Matched enamel'),
    ],
  },
  { key: 'accent', name: 'Accent', options: ACCENTS.map((a) => o(a.id, a.name)) },
];

export const SLOT = Object.fromEntries(SLOTS.map((s) => [s.key, s])) as Record<SlotKey, Slot>;
export const DARK = new Set(COLOURS.filter((c) => c.dark).map((c) => c.id));

// Cuteness rules: a combo that breaks one is never drawn.
const BRIMMED = new Set(["beanie", "hardhat", "beret", "visorcap", "chef", "wizard"]);
type Probe = Partial<Record<SlotKey, string>>;
export const RULES: Array<{ id: string; text: string; test: (c: Probe) => boolean }> = [
  { id: "goggles-hat", text: "Forehead goggles never share the brow with a hat", test: (c) => c.eyewear === "goggles" && BRIMMED.has(c.head ?? "") },
  { id: "one-big", text: "One large silhouette piece at most (tall hat or back piece)", test: (c) => (c.head === "chef" || c.head === "wizard") && (c.acc === "jetpack" || c.acc === "capelet") },
  { id: "visor-lids", text: "Tinted visor hides lids, so no wink or sleepy under it", test: (c) => c.eyewear === "visor" && (c.face === "wink" || c.face === "sleepy") },
  { id: "visor-bill", text: "Visor cap and tinted visor never stack", test: (c) => c.eyewear === "visor" && c.head === "visorcap" },
  { id: "monocle-wink", text: "Monocle never sits on the winking eye", test: (c) => c.eyewear === "monocle" && c.face === "wink" },
  { id: "seam-contrast", text: "Graphite seam never on a dark body", test: (c) => c.seam === "graphite" && DARK.has(c.colour ?? "") },
];

export function violation(c: Probe): (typeof RULES)[number] | null {
  for (const r of RULES) if (r.test(c)) return r;
  return null;
}

// ---------- hashing (the Studio's, unchanged) ----------
export function normalizeRole(s: unknown): string {
  return String(s || "").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
export function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
export function mulberry32(a: number): () => number {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function weightedPick(options: Option[], r: number): string {
  let sum = 0;
  for (const x of options) sum += x.w;
  let t = r * sum;
  for (const x of options) {
    t -= x.w;
    if (t <= 0) return x.id;
  }
  return options[options.length - 1]!.id;
}

const SAFE: Probe = { eyewear: "none", acc: "none", face: "beans", seam: "brass", head: "none" };
const slotRand = (slug: string, key: string, salt: number) => mulberry32(fnv1a(`pill-pal:${slug}:${key}:${salt}`))();

// ---------- the agent's hue ----------
// The ten agent hues (the ink screen's --u0..--u9, the WCAG AA set): a bot's body takes one of
// the Ink Vinyl colours nearest its handle's hue, so the picture and the handle agree.
export const AGENT_HUES = ["#E59743", "#C9A32E", "#97B249", "#5FBC76", "#13BC98", "#00BBBB", "#00B6D6", "#49B2F3", "#DE8DD6", "#F088B2"];

function hsl(hex: string): { h: number; s: number; l: number } {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h / 6, s, l };
}
const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 1 - Math.abs(a - b));

/** The Ink Vinyl colours a hue's bots are drawn in: the three nearest it on the colour wheel. */
export function hueColours(hue: number): string[] {
  const at = hsl(AGENT_HUES[((Math.trunc(hue) % 10) + 10) % 10]!).h;
  return COLOURS.filter((c) => hsl(c.hex).s > 0.25)
    .map((c) => ({ id: c.id, gap: hueGap(hsl(c.hex).h, at) }))
    .sort((a, b) => a.gap - b.gap || (a.id < b.id ? -1 : 1))
    .slice(0, 3)
    .map((c) => c.id);
}

export interface PalKey {
  /** The role's slug (`workhorse`). */
  role: string;
  /** The agent's handle (`workhorse-k3`); none for a role on its own. */
  handle?: string | null;
  /** The agent's hue, 0 to 9. */
  hue?: number | null;
  /** The harness the agent runs on, as the record names it (`claude-code`, `antigravity`). */
  harness?: string | null;
  /** Overrides the hash: the same seed, the same bot. */
  seed?: string | null;
}

export interface PalTraits {
  combo: Combo;
  /** The Crown Halo mark, or null when the harness is unknown. */
  harness: HarnessId | null;
  /** The combo's seed code (`PP-1A2B3C`, `PP-HIVE`). */
  code: string;
}

/**
 * The bot for (role, handle, hue): every slot hashed independently across the full part space, so
 * five `ops-*` agents never share a hat; a combo that breaks a cuteness rule is re-rolled, then
 * made safe, deterministically. Hive is always the Hive hero; a role shown without a handle wears
 * its hero when it has one.
 */
export function palTraits(k: PalKey): PalTraits {
  const role = normalizeRole(k.role);
  const handle = normalizeRole(k.handle);
  const harness = harnessMark(k.harness);
  // A project's own Hive: still crowned, still Hive, but its own colour and finish, so each project reads apart.
  if (role === "hive" && k.seed) {
    const combo = hiveFor(String(k.seed));
    return { combo, harness, code: encode(combo) };
  }
  const hero = role === "hive" || (!handle && !k.seed && role === "workhorse") ? (role as "hive" | "workhorse") : null;
  if (hero) {
    const combo = heroCombo(hero);
    return { combo, harness, code: encode(combo) };
  }
  const hasHue = k.hue !== null && k.hue !== undefined && Number.isFinite(Number(k.hue));
  const slug = k.seed ? `seed:${k.seed}` : `${role}/${handle}/${hasHue ? ((Math.trunc(Number(k.hue)) % 10) + 10) % 10 : "-"}`;
  const c = {} as Combo;
  for (const s of SLOTS) {
    const options = s.key === "colour" && hasHue ? hueColours(Number(k.hue)).map((id) => o(id, id)) : s.options;
    c[s.key] = weightedPick(options, slotRand(slug, s.key, 0));
  }
  const order: SlotKey[] = ["eyewear", "acc", "face", "seam", "head"];
  for (let n = 1; n <= 24; n++) {
    const r = violation(c);
    if (!r) break;
    const key = order.find((x) => !r.test({ ...c, [x]: "__probe__" }));
    if (!key) break;
    c[key] = weightedPick(SLOT[key].options, slotRand(slug, key, 1000 * n));
  }
  for (let n = 0; n < 8; n++) {
    const r = violation(c);
    if (!r) break;
    const key = (Object.keys(SAFE) as SlotKey[]).find((x) => !r.test({ ...c, [x]: SAFE[x] }));
    if (!key) break;
    c[key] = SAFE[key]!;
  }
  return { combo: c, harness, code: encode(c) };
}

// ---------- a project's Hive ----------
// Hive's crown and gold stay; the body takes one of these saturated Ink Vinyl hues (Hive's own red among them), and
// a few quiet parts vary with it. No graphite seam (dark bodies) and no wink (monocles), so every pick is cute.
export const HIVE_COLOURS = ["crimson", "cobalt", "violet", "teal", "tangerine", "jade", "cerulean", "marigold", "coral", "plum", "indigo", "forest", "rose", "terracotta"];
const HIVE_PARTS: Record<Exclude<SlotKey, "colour" | "head">, Option[]> = {
  eyewear: [o("none", "None", 4), o("round", "Round specs"), o("scholar", "Scholar frames"), o("monocle", "Monocle"), o("hex", "Hex frames")],
  face: [o("beans", "Glossy beans", 2), o("happy", "Happy arcs"), o("curious", "Curious brows"), o("bright", "Bright wide"), o("catsmile", "Cat smile")],
  acc: [o("none", "None", 2), o("scarf", "Knit scarf"), o("bowtie", "Bow tie"), o("capelet", "Capelet"), o("collar", "Shoulder collar"), o("lanyard", "Lanyard")],
  finish: [o("solid", "Solid", 2), o("stripe", "Racing stripe"), o("band", "Waist band"), o("dipped", "Dipped two-tone"), o("dots", "Micro-dot band")],
  shape: [o("classic", "Classic", 2), o("chubby", "Compact chubby"), o("sleek", "Tall sleek")],
  seam: [o("brass", "Brushed brass", 2), o("chrome", "Chrome"), o("enamel", "Matched enamel")],
  accent: [o("gold", "Gold", 3), o("cream", "Cream"), o("coral", "Coral"), o("mint", "Mint"), o("split-warm", "Split warm")],
};
/** A pal's seed: a project's Hive is that project's own (its id); any other pal keys on role, handle and hue. */
export function hiveSeed(role: unknown, project: unknown): string | null {
  const p = typeof project === "string" ? project : "";
  return normalizeRole(role) === "hive" && p ? p : null;
}

/**
 * The seed a thread's pal is drawn from. Only a Hive has one: a project's lead Hive (no parent) is the project's own,
 * and a helper a Hive lead spawned (it inherits the Hive role) gets `project:handle`, so it keeps the crown but never
 * wears its lead's colour or parts. Anyone else keys on role, handle and hue (no seed).
 */
export function palSeedOf(thread: { project?: unknown; parent?: unknown; handle?: unknown; id?: unknown } | null | undefined, roleName: unknown, project?: unknown): string | undefined {
  if (normalizeRole(roleName) !== "hive") return undefined;
  const t = thread ?? {};
  const p = typeof t.project === "string" && t.project ? t.project : typeof project === "string" ? project : "";
  if (!p) return undefined;
  const link = t.parent as { thread?: unknown } | string | null | undefined;
  const parented = typeof link === "string" ? !!link : !!(link && typeof link === "object" && link.thread);
  if (!parented) return p;
  const who = (typeof t.handle === "string" && t.handle) || (typeof t.id === "string" && t.id) || "";
  if (!who) return p;
  // Salted until it reads apart from the lead: another code and another body colour.
  const lead = hiveFor(p);
  for (let n = 0; n < 32; n++) {
    const seed = n ? `${p}:${who}#${n}` : `${p}:${who}`;
    const c = hiveFor(seed);
    if (c.colour !== lead.colour && encode(c) !== encode(lead)) return seed;
  }
  return `${p}:${who}`;
}

/** The Hive of one project (its id as the seed): the same project, the same Hive. */
export function hiveFor(seed: string): Combo {
  const slug = `hive:${seed}`;
  const c = { head: "crown", colour: HIVE_COLOURS[Math.floor(slotRand(slug, "colour", 0) * HIVE_COLOURS.length)]! } as Combo;
  for (const key of Object.keys(HIVE_PARTS) as Array<keyof typeof HIVE_PARTS>) c[key] = weightedPick(HIVE_PARTS[key], slotRand(slug, key, 0));
  for (let n = 0; n < 8; n++) {
    const r = violation(c);
    if (!r) break;
    const key = (Object.keys(SAFE) as SlotKey[]).find((x) => x !== "head" && !r.test({ ...c, [x]: SAFE[x] }));
    if (!key) break;
    c[key] = SAFE[key]!;
  }
  return c;
}

// ---------- seed codes ----------
const RADIX = SLOTS.map((s) => s.options.length);
export function encode(c: Combo): string {
  if (c.hero) return "PP-" + (c.hero === "hive" ? "HIVE" : "WORK");
  let n = 0;
  SLOTS.forEach((s, i) => {
    n = n * RADIX[i]! + Math.max(0, s.options.findIndex((x) => x.id === c[s.key]));
  });
  return "PP-" + n.toString(36).toUpperCase().padStart(6, "0");
}
export function heroCombo(id: "hive" | "workhorse"): Combo {
  const h = HEROES[id];
  return { hero: id, colour: id, ...h.traits };
}
export function colourHex(id: string): string {
  return (COLOURS.find((x) => x.id === id) || (HEROES as Record<string, { hex: string }>)[id] || COLOURS[0]!).hex;
}
