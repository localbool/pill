// When a part of an ask is asked (Asks v2, slice 3b), as the record decides it (`pill-proto`'s `when.rs`): a condition
// on the answers to other parts of the same ask. The predictor reads it (`predict.ts`): an ask is answered once every
// part asked now and required has its answer, never while a part a condition leaves out is unanswered. The same
// reading as the app's own (`app/src/asks/when.ts`, which also reads the options picked on a card before they are
// sent); a test there holds the two to the same answers. A part that is not asked reads as unanswered; a private value
// is never read (`equals` and `any_of` never match one). A model picked (`kind: "model"`) reads as its name, trimmed;
// "Use default" (no `model`) as `default`: both are answered, and only a model picked is not empty.

export type When =
  | { selected: { part: string; option: string } }
  | { equals: { part: string; value: string } }
  | { any_of: { part: string; values: string[] } }
  | { answered: { part: string } }
  | { non_empty: { part: string } }
  | { all: When[] }
  | { any: When[] }
  | { not: When };

/**
 * An answer's value, as the record writes it (`AnswerValue`). Uploaded files (`kind: "files"`) are answered and, with
 * any file in them, not empty; they are never words, so `equals`, `any_of` and `selected` never match them. `stored` is
 * what the hub kept of them, absent on a value drawn before the hub took it.
 */
export type Value = { kind: string; options?: unknown; text?: unknown; files?: unknown; stored?: unknown; model?: unknown };

/** A `model` answer's model name, trimmed: null for "Use default" (none) or anything that is not a model. */
function modelName(v: Value): string | null {
  const m = v.model;
  return isObj(m) && typeof m.model === "string" ? m.model.trim() : null;
}

/** A part's answer as a condition reads it: none while the part is not asked or not answered. */
export type Look = (part: string) => Value | null;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The words an answer is, for `equals` and `any_of`: never a private value's. */
function valueWords(v: Value): string | null {
  switch (v.kind) {
    case "yes":
    case "no":
    case "always":
      return v.kind;
    case "text":
      return typeof v.text === "string" ? v.text.trim() : null;
    case "chosen": {
      const o = strs(v.options);
      return o.length === 1 ? o[0]! : null;
    }
    case "model":
      // No model at all is "Use default"; a model that is not one is never words.
      return v.model === undefined || v.model === null ? "default" : modelName(v);
    default:
      return null;
  }
}

/** Whether a condition holds, reading each part's answer through `look`. Anything it cannot read does not hold. */
export function evalWhen(when: unknown, look: Look): boolean {
  if (!isObj(when)) return false;
  const [kind, body] = Object.entries(when)[0] ?? [];
  const b = isObj(body) ? body : {};
  const part = typeof b.part === "string" ? b.part : "";
  switch (kind) {
    case "selected": {
      const v = look(part);
      return v?.kind === "chosen" && strs(v.options).includes(String(b.option));
    }
    case "equals": {
      const v = look(part);
      const w = v ? valueWords(v) : null;
      return w !== null && w === b.value;
    }
    case "any_of": {
      const v = look(part);
      const values = strs(b.values);
      if (!v) return false;
      if (v.kind === "chosen") return strs(v.options).some((o) => values.includes(o));
      const w = valueWords(v);
      return w !== null && values.includes(w);
    }
    case "answered":
      return !!look(part);
    case "non_empty": {
      const v = look(part);
      if (!v) return false;
      if (v.kind === "text") return typeof v.text === "string" && v.text.trim() !== "";
      if (v.kind === "chosen") return strs(v.options).length > 0;
      if (v.kind === "files") return Array.isArray(v.files) && v.files.length > 0;
      if (v.kind === "model") return (modelName(v) ?? "") !== "";
      return true;
    }
    case "all":
      return Array.isArray(body) && body.length > 0 && body.every((w) => evalWhen(w, look));
    case "any":
      return Array.isArray(body) && body.some((w) => evalWhen(w, look));
    case "not":
      return !evalWhen(body, look);
    default:
      return false;
  }
}

/** The parts a condition reads, each once. */
export function whenParts(when: unknown, out: string[] = []): string[] {
  if (!isObj(when)) return out;
  const [kind, body] = Object.entries(when)[0] ?? [];
  if (kind === "all" || kind === "any") for (const w of Array.isArray(body) ? body : []) whenParts(w, out);
  else if (kind === "not") whenParts(body, out);
  else if (isObj(body) && typeof body.part === "string" && !out.includes(body.part)) out.push(body.part);
  return out;
}

/** A part as the card reads it: its id, its `when`, and its answer's value if it has one. */
export type PartRow = { id?: unknown; when?: unknown; answer?: unknown };

/**
 * The ids of the parts asked now: a part with no `when`, or one whose `when` holds of the parts asked. `staged` gives a
 * part's value before it is sent (the options picked on the card), read in place of none. A cycle reads as not holding.
 */
export function activePartIds(parts: PartRow[], staged: (part: string) => Value | null = () => null): Set<string> {
  const byId = new Map<string, PartRow>();
  for (const p of parts) if (typeof p.id === "string") byId.set(p.id, p);
  const state = new Map<string, "busy" | "on" | "off">();
  const valueOf = (p: PartRow): Value | null => {
    const a = isObj(p.answer) ? p.answer : null;
    const v = a && isObj(a.value) ? (a.value as Value) : null;
    return v ?? staged(String(p.id));
  };
  const visit = (id: string): boolean => {
    const s = state.get(id);
    if (s === "on") return true;
    if (s === "off" || s === "busy") return false;
    const p = byId.get(id);
    if (!p) return false;
    if (!isObj(p.when)) {
      state.set(id, "on");
      return true;
    }
    state.set(id, "busy");
    const on = new Map(whenParts(p.when).map((q) => [q, visit(q)] as const));
    const look: Look = (q) => (on.get(q) && byId.has(q) ? valueOf(byId.get(q)!) : null);
    const holds = evalWhen(p.when, look);
    state.set(id, holds ? "on" : "off");
    return holds;
  };
  const out = new Set<string>();
  for (const id of byId.keys()) if (visit(id)) out.add(id);
  return out;
}
