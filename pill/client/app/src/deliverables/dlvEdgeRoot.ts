/**
 * A file Expanded with no room kept for the folded column's strip, said on the document's root (`data-u-dlv-edge`):
 * `toggle` while its bar's own sidebar toggle (`.dlv-sb-toggle`) is drawn (no strip, no room for one: a file drawn, or one that could not be read), `opening` while
 * it is still opening (no room, so the file never jumps as it draws; the strip stays over the skeleton). Said by
 * `expandedFocus.ts`, read by `design/sidebar-ux.css` (#42252). A `:has(>.main.dlv-page .dlv-sb-toggle)` on the app's
 * frame did the same, re-tested on every change anywhere in the app (css-has-perf.test.mjs).
 * Counted, so a page that goes as the next comes takes nothing from the next. No imports: a leaf.
 */
export type DlvEdgeKind = "toggle" | "opening";

const held: Record<DlvEdgeKind, number> = { toggle: 0, opening: 0 };

function write(): void {
  if (typeof document === "undefined") return;
  const doc = document.documentElement;
  const v = held.toggle > 0 ? "toggle" : held.opening > 0 ? "opening" : null;
  if (doc.getAttribute("data-u-dlv-edge") === v) return;
  if (v) doc.setAttribute("data-u-dlv-edge", v);
  else doc.removeAttribute("data-u-dlv-edge");
}

/** Says an Expanded file is `kind`; the function it gives back says it no longer is (once, however often called). */
export function holdDlvEdge(kind: DlvEdgeKind): () => void {
  held[kind]++;
  write();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    held[kind] = Math.max(0, held[kind] - 1);
    write();
  };
}
