// Selector lists read as CSS reads them, for the tests that read the app's stylesheets as text: a comma, a parenthesis
// or a bracket inside a quoted string (`[aria-label="Open (a, b"]`) or escaped (`.a\(`, `.b\,c`) is part of the
// selector it stands in, never structure. `test/css-selectors.test.mjs` holds both to that.

/** A selector list split at its top-level commas only, each selector trimmed (empty ones left out): a comma inside
 *  `(...)`, `[...]`, a quoted string or after a `\` belongs to the selector it stands in (`:not(.a, :is(.b))`,
 *  `[title="a,b"]`, `.a\,b`), however deep. A value's list (shadows) splits the same way, and with `sep` `;` a rule's
 *  declarations. */
export const splitList = (list, sep = ",") => {
  const out = [];
  let depth = 0, quote = "", start = 0;
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
    } else if (ch === "\\") i++;
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if ((ch === ")" || ch === "]") && depth > 0) depth--;
    else if (ch === sep && depth === 0) {
      out.push(list.slice(start, i));
      start = i + 1;
    }
  }
  out.push(list.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
};

/** Whether a selector (or list) comes out whole: every `(` and `[` closed by its own `)` or `]`, in order, never a
 *  closer before its opener, no quoted string left open and no `\` with nothing after it. What is quoted or escaped is
 *  not counted, so `.a\(` and `[aria-label="Open ("]` are whole and `.a:not(.b` or `[title="x]` are not. */
export const balanced = (sel) => {
  const open = [];
  let quote = "";
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (ch === "\\") {
      if (++i >= sel.length) return false;
    } else if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") open.push(")");
    else if (ch === "[") open.push("]");
    else if ((ch === ")" || ch === "]") && open.pop() !== ch) return false;
  }
  return !quote && open.length === 0;
};

/** The one `atRule` block (`@media (pointer:coarse)`) of a sheet that holds `marker`, a piece of a rule that says which
 *  block is meant: a sheet has several blocks of one query, and a later feature may append its own, so neither the first
 *  nor the last is any one feature's. `text` is the whole block, `start` where it begins. The sheet's comments are out
 *  already; a brace inside a quoted string is not structure. Throws unless exactly one block holds it, and on a block
 *  of the query that never closes (it would run on to the sheet's end and seem to hold whatever follows it). */
export const atRuleHolding = (css, atRule, marker) => {
  const found = [];
  for (let start = css.indexOf(`${atRule}{`); start >= 0; start = css.indexOf(`${atRule}{`, start + 1)) {
    let depth = 0, quote = "", closed = false, end = start + atRule.length;
    for (; end < css.length; end++) {
      const ch = css[end];
      if (ch === "\\") end++;
      else if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        closed = true;
        break;
      }
    }
    if (!closed) throw new Error(`unclosed \`${atRule}\` block at ${start}`);
    const text = css.slice(start, end + 1);
    if (text.includes(marker)) found.push({ start, text });
  }
  if (found.length !== 1) throw new Error(`${found.length} \`${atRule}\` blocks hold \`${marker}\`, not 1`);
  return found[0];
};
