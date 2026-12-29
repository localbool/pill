// A pill.dev action's ask as fields, not as text run together. The record says a setting it asks about as
// "Label: value; Label: value" (and what it is now the same way, or as one plain value): read back into labelled rows
// so each field stands on its own line. Nothing is dropped: a "; " inside a value stays in that value, and text that
// is not fields at all is left as it is.

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/** One field of a change: its label, what it would be, and what it is now when that was said. */
export type Field = { label: string; after: string; before: string };

const LABELLED = /^([A-Z][A-Za-z0-9 '()]{0,39}): ([\s\S]*)$/;

/**
 * "Label: value; Label: value" as pairs, or null when the text does not start with a label. `asWritten`: each value with
 * the spaces it starts with, where they say whose words it is (`PluginAsk.tsx`).
 */
export function splitFields(text: string, asWritten = false): Array<[string, string]> | null {
  const t = text.trim();
  if (!t) return null;
  const out: Array<[string, string]> = [];
  for (const seg of t.split("; ")) {
    const m = LABELLED.exec(seg);
    if (m) out.push([m[1]!.trim(), asWritten ? m[2]! : m[2]!.trim()]);
    else if (out.length) out[out.length - 1]![1] += `; ${seg}`;
    else return null;
  }
  return out;
}

/**
 * A change's fields, when it reads as fields: always for a setting the record asks about (`setting`), and for any
 * other change only when it holds two fields or more, so a rule that happens to start "Note: " stays a sentence.
 * `now` is what it is now when that is one plain value, not fields.
 */
export function changeFields(before: string, after: string, setting: boolean): { rows: Field[]; now: string } | null {
  const a = splitFields(after);
  if (!a || (!setting && a.length < 2)) return null;
  const b = splitFields(before);
  const was = new Map((b ?? []).map(([l, v]) => [l, v]));
  return {
    rows: a.map(([label, value]) => ({ label, after: value, before: was.get(label) ?? "" })),
    now: b ? "" : before.trim(),
  };
}

/** The words of an approval's action, or none when it is the machine key of a send to one recipient, which the title says. */
export function actionWords(action: unknown): string {
  const a = str(action).trim();
  return /^channel\.send:/.test(a) ? "" : a;
}
