// A source as it reads in English: every `t("shell.side.move", { name: name() })` in it as the words that key says,
// written as they were before they had one (`` `Move ${name()}` ``; `title="Move"`; `<span>Move</span>`). A test that
// holds a screen's source to its words reads it through here, so it holds the key and the English catalog both: another
// key, or another word under it, and the words it looks for are not there.

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const EN = resolve(dirname(fileURLToPath(import.meta.url)), "../src/i18n/catalogs/en");

let held;
/** The English words by whole key (`shell.side.move`), from the catalogs as they are written. */
export function englishWords() {
  if (held) return held;
  held = new Map();
  for (const f of readdirSync(EN).filter((f) => f !== "index.ts")) {
    const body = /english\("(\w+)", (\{[\s\S]*\})\);\s*$/.exec(readFileSync(join(EN, f), "utf8"));
    if (!body) throw new Error(`${f} is no catalog`);
    for (const [key, words] of Object.entries(new Function(`return ${body[2]};`)())) held.set(`${body[1]}.${key}`, words);
  }
  return held;
}

/** Where the string or template opening at `at` ends, a template's own `${…}` passed over with what is in them. */
function ends(text, at) {
  const c = text[at];
  let i = at + 1;
  for (; i < text.length && text[i] !== c; i++) {
    if (text[i] === "\\") i++;
    else if (c === "`" && text[i] === "$" && text[i + 1] === "{") {
      i = closes(text, i + 1);
      if (i < 0) return -1;
    }
  }
  return i;
}

/** Where the bracket at `open` closes, strings and templates passed over; -1 where it does not. */
function closes(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if ("\"'`".includes(c)) {
      i = ends(text, i);
      if (i < 0) return -1;
    } else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c) && --depth === 0) return i;
  }
  return -1;
}

/** `{ name: name(), n: String(n) }` as `{ name: "name()", n: "n" }`: each value's code, a number said as a string as the number. */
function params(code) {
  const out = {};
  const inner = code.trim().replace(/^\{|\}$/g, "");
  let from = 0;
  const take = (part) => {
    const m = /^\s*(\w+)\s*(?::([\s\S]*))?$/.exec(part);
    if (!m) return;
    const value = (m[2] ?? m[1]).trim();
    out[m[1]] = value.startsWith("String(") && closes(value, 6) === value.length - 1 ? value.slice(7, -1) : value;
  };
  for (let i = 0; i < inner.length; i++) {
    if ("([{\"'`".includes(inner[i])) i = "([{".includes(inner[i]) ? closes(inner, i) : ends(inner, i);
    else if (inner[i] === ",") (take(inner.slice(from, i)), (from = i + 1));
    if (i < 0) break;
  }
  take(inner.slice(from));
  return out;
}

/** The secret form's own ways of saying a word (`secret-form/say.ts`, `early.ts`): `say("band.to")`, its key with no namespace. */
export const SECRET_FORM = { say: "secretForm", sayVault: "vault" };

/** Marks round a word put in here, so only those are written as they stood in the markup, never a string that was there. */
const IN = "\u0001";

/**
 * `text` with its keys said in English, one chosen where it is said too (`t(on ? "a.b" : "a.c")` as `on ? "B" : "C"`).
 * `lookups`: a source's own functions that say the words of one namespace by their bare keys, each with that namespace;
 * with "" for one that is `t` by another name, taking whole keys.
 */
export function asEnglish(text, lookups = {}) {
  const words = englishWords();
  const whole = (name, key) => (name === "t" || lookups[name] === "" ? key : `${lookups[name]}.${key}`);
  const said = (source) => {
    let out = "";
    let from = 0;
    for (const m of source.matchAll(new RegExp(`(?<![\\w.$])(${["t", ...Object.keys(lookups)].join("|")})\\(`, "g"))) {
      if (m.index < from) continue;
      const end = closes(source, m.index + m[1].length);
      if (end < 0) continue;
      const inner = source.slice(m.index + m[0].length, end);
      const arg = /^\s*(?:([^,]*?)\s*\?\s*"([a-z][\w.]*)"\s*:\s*)?"([a-z][\w.]*)"\s*(?:,([\s\S]*))?$/.exec(inner);
      const keys = arg && (arg[2] ? [arg[2], arg[3]] : [arg[3]]).map((k) => whole(m[1], k));
      if (!keys?.every((k) => words.has(k))) continue;
      const rest = (arg[4] ?? "").trim().replace(/,$/, "");
      const given = rest ? params(said(rest).replaceAll(IN, "")) : null;
      const each = keys.map((k) => (given ? `\`${words.get(k).replace(/\{(\w+)\}/g, (all, p) => (p in given ? `\${${given[p]}}` : all))}\`` : `${IN}${JSON.stringify(words.get(k))}${IN}`));
      out += source.slice(from, m.index) + (arg[2] ? `${arg[1]} ? ${each[0]} : ${each[1]}` : each[0]);
      from = end + 1;
    }
    return out + source.slice(from);
  };
  return said(text)
    .replace(/^import "(?:\.\.?\/)+i18n\/catalogs\/en\/\w+";\n|^import \{ t(?: as \w+)? \} from "(?:\.\.?\/)+i18n\/t";\n/gm, "")
    .replace(/=\{\u0001("[^"\\{}<>]*")\u0001\}/g, "=$1")
    .replace(/(?<=[>}]\s*)\{\u0001"([^"\\{}<>]*)"\u0001\}(?=\s*[<{])/g, "$1")
    .replaceAll(IN, "");
}
