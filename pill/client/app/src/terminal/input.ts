// What a screen types into a terminal, as Wave 1's wire takes it: bytes in base64, numbered from 1 by the screen's own
// `viewer_id`, each piece at most 64 KiB of base64 (48 KiB of bytes), sent in order.

/** The most bytes one input carries: 48 KiB is exactly 64 KiB once in base64. */
export const INPUT_BYTES_MOST = 48 * 1024;

/** A fresh `viewer_id` for one screen of a terminal, for as long as it types into it. */
export function newViewerId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return `v-${c.randomUUID()}`;
  return `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * One screen's numbering: `next()` is 1 first, then 2, 3… never 0 (`TERMINAL_INPUT_SEQ_ZERO`), never the same twice.
 * A screen that numbers again from 1 takes a new id (`renew`).
 */
export class ViewerInput {
  id: string;
  private seq = 0;
  constructor(id: string = newViewerId()) {
    this.id = id;
  }
  next(): number {
    return ++this.seq;
  }
  /** The last number given (0 before the first). */
  last(): number {
    return this.seq;
  }
  renew(): void {
    this.id = newViewerId();
    this.seq = 0;
  }
}

const enc = new TextEncoder();

/** `onData`'s text as its UTF-8 bytes. */
export function textBytes(data: string): Uint8Array {
  return enc.encode(data);
}

/** `onBinary`'s string (one byte a character, as xterm.js gives mouse reports in X10 mode) as its bytes. */
export function binaryBytes(data: string): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data.charCodeAt(i) & 0xff;
  return out;
}

/** Bytes as base64, in pieces of at most `INPUT_BYTES_MOST` bytes each. */
export function inputPieces(bytes: Uint8Array, most = INPUT_BYTES_MOST): string[] {
  const out: string[] = [];
  for (let at = 0; at < bytes.length; at += most) out.push(toBase64(bytes.subarray(at, Math.min(bytes.length, at + most))));
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  const STEP = 0x8000;
  for (let i = 0; i < bytes.length; i += STEP) s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + STEP)));
  return btoa(s);
}

/** The platform's own decoder where it has one (Safari 18.2, Chrome 140, Firefox 133): many times the loop's speed. */
const nativeB64 = (Uint8Array as unknown as { fromBase64?: (b64: string) => Uint8Array }).fromBase64;

export function fromBase64(b64: string): Uint8Array {
  if (typeof nativeB64 === "function") return nativeB64.call(Uint8Array, b64);
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** The size a pane asks for, when it changed and can be drawn at all (a hidden pane is 0 wide): else null. */
export function sizeToSend(was: { cols: number; rows: number } | null, now: { cols: number; rows: number }): { cols: number; rows: number } | null {
  if (!(now.cols > 0 && now.rows > 0)) return null;
  if (was && was.cols === now.cols && was.rows === now.rows) return null;
  return { cols: now.cols, rows: now.rows };
}

// ------------------------------------------------------------------ keys under a finger, as a hardware keyboard sends them

/** The modifiers a key goes with. */
export interface Mods {
  ctrl: boolean;
  alt: boolean;
  meta: boolean;
  shift: boolean;
}
export const NO_MODS: Mods = { ctrl: false, alt: false, meta: false, shift: false };
export const anyMod = (m: Mods): boolean => m.ctrl || m.alt || m.meta || m.shift;

/** xterm's number for the modifiers held (`CSI 1 ; m A`): 1 with none. */
export const modsNumber = (m: Mods): number => 1 + (m.shift ? 1 : 0) + (m.alt ? 2 : 0) + (m.ctrl ? 4 : 0) + (m.meta ? 8 : 0);

/** A character with Ctrl held, as xterm.js folds it; one it has no control character for stays as it is. */
function folded(c: string): string {
  const up = c.toUpperCase().charCodeAt(0);
  // `@ A-Z [ \ ] ^ _`: their control characters, 0 to 31.
  if (up >= 64 && up <= 95) return String.fromCharCode(up - 64);
  if (c === " " || c === "2") return "\x00";
  // 3 to 7: escape and the four separators; 8, and `?`: delete.
  if (c >= "3" && c <= "7") return String.fromCharCode(c.charCodeAt(0) - 51 + 27);
  if (c === "?" || c === "8") return "\x7f";
  if (c === "/" || c === "-") return "\x1f";
  if (c === "`") return "\x00";
  if (c === "~") return "\x1e";
  if (c === "{") return "\x1b";
  if (c === "|") return "\x1c";
  if (c === "}") return "\x1d";
  return c;
}

/**
 * One character typed (a letter, a sign, or the byte of Tab, Backspace, Enter or Escape) with `mods`: Shift uppercases,
 * Ctrl folds, Alt or Meta leads with Escape. Shift Tab is its own sequence; Ctrl Backspace deletes a word (`08`).
 */
export function withModifiers(key: string, mods: Mods): string {
  if (!anyMod(mods)) return key;
  const lead = mods.alt || mods.meta ? "\x1b" : "";
  if (key === "\t") return mods.shift ? "\x1b[Z" : `${lead}\t`;
  if (key === "\x7f") return `${lead}${mods.ctrl ? "\b" : "\x7f"}`;
  if (key === "\r" || key === "\x1b") return `${lead}${key}`;
  // One character, however many units of UTF-16 it is.
  if ([...key].length !== 1) return key;
  let out = mods.shift ? key.toUpperCase() : key;
  if (mods.ctrl) out = folded(out);
  return `${lead}${out}`;
}

/** The keys that are a sequence of their own, by how each is built. */
const LETTERED = { Up: "A", Down: "B", Right: "C", Left: "D", Home: "H", End: "F" } as const;
const NUMBERED = { Ins: 2, Del: 3, PgUp: 5, PgDn: 6, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 } as const;
const PF = { F1: "P", F2: "Q", F3: "R", F4: "S" } as const;
const TYPED = { Esc: "\x1b", Tab: "\t", Bksp: "\x7f", Enter: "\r" } as const;
export type NamedKey = keyof typeof LETTERED | keyof typeof NUMBERED | keyof typeof PF | keyof typeof TYPED;

const has = <T extends object>(t: T, k: string): k is Extract<keyof T, string> => Object.hasOwn(t, k);

/**
 * A named key's bytes (xterm.js 6 `Keyboard.ts`): arrows, Home and End `CSI A`, `SS3 A` in application cursor mode
 * (`DECCKM`, as `less` and `vim` set it: `app`), `CSI 1 ; m A` with modifiers in either; Insert to Page Down and F5 to
 * F12 `CSI n ~`, `CSI n ; m ~`; F1 to F4 `SS3 P`, `CSI 1 ; m P`; Escape, Tab, Backspace and Enter as typed.
 */
export function keyBytes(name: NamedKey, app: boolean, mods: Mods = NO_MODS): string {
  const m = modsNumber(mods);
  if (has(LETTERED, name)) return m > 1 ? `\x1b[1;${m}${LETTERED[name]}` : `\x1b${app ? "O" : "["}${LETTERED[name]}`;
  if (has(NUMBERED, name)) return m > 1 ? `\x1b[${NUMBERED[name]};${m}~` : `\x1b[${NUMBERED[name]}~`;
  if (has(PF, name)) return m > 1 ? `\x1b[1;${m}${PF[name]}` : `\x1bO${PF[name]}`;
  return withModifiers(TYPED[name], mods);
}
