// Compare's stepper on the main side (DL-2C follow-up R8): the change in view (`activeSelection` while comparing) is
// brought into view and marked where an adapter draws it, a sheet's cells, a document's block, a code file's lines, a
// table's rows, each by the same mark (`data-dlv-mark`). Marks live in the page and in a view's open shadow roots (a
// code file's `@pierre/diffs` lines), where the page's stylesheet does not reach: the mark's look is taught there too.

import type { DeliverableSelector } from "./types";

/** The attribute a marked element carries. */
export const COMPARE_MARK_ATTR = "data-dlv-mark";

/** The mark's look: a tint and an inset edge in the text's own colour, light or dark alike. */
export const COMPARE_MARK_CSS =
  "[data-dlv-mark]{background-color:color-mix(in srgb,var(--u-text) 14%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--u-text) 45%,transparent)}";

/**
 * The change Compare's stepper is on, for an adapter's main side: none outside Compare. The surface hands the same
 * object while the change is the same (`DeliverableSurface` `compareMark`, equal by value), so a re-read never moves
 * the view back to it.
 */
export function compareTarget(props: { placement?: string; activeSelection?: DeliverableSelector | null }): DeliverableSelector | null {
  return props.placement === "compare" ? (props.activeSelection ?? null) : null;
}

const taught = new WeakSet<ShadowRoot>();
let sheet: CSSStyleSheet | null = null;

/** Teaches a shadow root the mark's look, once. */
function teach(shadow: ShadowRoot): void {
  if (taught.has(shadow)) return;
  taught.add(shadow);
  try {
    if ("adoptedStyleSheets" in shadow && typeof CSSStyleSheet === "function" && "replaceSync" in CSSStyleSheet.prototype) {
      sheet ??= (() => {
        const s = new CSSStyleSheet();
        s.replaceSync(COMPARE_MARK_CSS);
        return s;
      })();
      if (!shadow.adoptedStyleSheets.includes(sheet)) shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
      return;
    }
  } catch {
    // Adopted sheets refused: a `<style>` instead.
  }
  const style = (shadow.ownerDocument ?? document).createElement("style");
  style.textContent = COMPARE_MARK_CSS;
  shadow.appendChild(style);
}

/** `root` and every open shadow root under it. */
function scopes(root: ParentNode): ParentNode[] {
  const out: ParentNode[] = [root];
  for (let i = 0; i < out.length; i++) {
    for (const el of out[i]!.querySelectorAll("*")) if (el.shadowRoot) out.push(el.shadowRoot);
  }
  return out;
}

/** Every element under `root` (shadow roots too) that `selector` names: the scopes walked once, whatever it lists. */
export function findIn(root: ParentNode, selector: string): Element[] {
  if (!selector) return [];
  return scopes(root).flatMap((s) => [...s.querySelectorAll(selector)]);
}

/**
 * Marks `els` under `root` as the change in view, lets go of any mark before, and brings the first into view. Empty
 * `els`: the marks are let go of alone.
 */
export function markChange(root: ParentNode | null | undefined, els: readonly Element[]): void {
  if (!root) return;
  const keep = new Set(els);
  // The scopes walked once for the whole call (M4), never once per mark.
  for (const scope of scopes(root)) for (const was of scope.querySelectorAll(`[${COMPARE_MARK_ATTR}]`)) if (!keep.has(was)) was.removeAttribute(COMPARE_MARK_ATTR);
  for (const el of els) {
    el.setAttribute(COMPARE_MARK_ATTR, "");
    const top = el.getRootNode();
    if (typeof ShadowRoot !== "undefined" && top instanceof ShadowRoot) teach(top);
  }
  els[0]?.scrollIntoView({ block: "center", inline: "nearest" });
}

/** A selector as words that are equal when it is the same change: what an effect keys on. */
export function selectorKey(s: DeliverableSelector | null | undefined): string | null {
  return s ? JSON.stringify(s) : null;
}

/**
 * The block of a document a text change names (`exact`, told apart by its `prefix` and `suffix` where several hold it):
 * none for empty words.
 */
export function blockFor<E>(blocks: readonly E[], textOf: (b: E) => string, target: { exact: string; prefix?: string; suffix?: string }): E | null {
  const exact = target.exact;
  if (!exact.trim()) return null;
  const holding = blocks.filter((b) => textOf(b).includes(exact));
  if (holding.length <= 1) return holding[0] ?? null;
  const score = (b: E) => {
    const t = textOf(b);
    let n = 0;
    if (target.prefix && t.includes(target.prefix + exact)) n += 2;
    else if (target.prefix && t.includes(target.prefix.slice(-24))) n += 1;
    if (target.suffix && t.includes(exact + target.suffix)) n += 2;
    else if (target.suffix && t.includes(target.suffix.slice(0, 24))) n += 1;
    return n;
  };
  return holding.reduce((best, b) => (score(b) > score(best) ? b : best), holding[0]!);
}
