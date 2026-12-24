// Where spoken words land in a field: at its cursor, spaced from what is around them. Pure DOM, no recorder and no hub
// line, so a screen that only takes the words in (a deliverable's note field, drawn on the server too) imports this
// alone; `record.ts` gives it on as before.

/** Puts words at a field's cursor, spaced from what is around them. */
export function insertAt(field: HTMLTextAreaElement | HTMLInputElement, words: string): string {
  const v = field.value;
  const a = field.selectionStart ?? v.length;
  const b = field.selectionEnd ?? v.length;
  const before = v.slice(0, a);
  const after = v.slice(b);
  const pre = before && !/\s$/.test(before) ? " " : "";
  const post = after && !/^\s/.test(after) ? " " : "";
  const next = `${before}${pre}${words}${post}${after}`;
  field.value = next;
  const at = before.length + pre.length + words.length;
  field.setSelectionRange(at, at);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return next;
}
