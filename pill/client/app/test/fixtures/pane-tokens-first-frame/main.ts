// The app's own `watchPane` (shell/viewport.ts) on a bare frame, for test/webkit-qa/pane-tokens-first-frame.mjs. The
// thread's observer comes first, as on a load straight onto a thread: it puts the file beside the pane at 900px and
// over, and so moves the pane's padding in the step that then tells `watchPane`.

import { paneTokens, paneWidth, watchPane } from "../../../src/shell/viewport";

const app = document.querySelector<HTMLElement>(".app")!;
const th = document.querySelector<HTMLElement>(".th")!;
const box = (el: Element) => {
  const s = getComputedStyle(el);
  return el.getBoundingClientRect().width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
};

new ResizeObserver(() => {
  if (th.clientWidth >= 900) th.setAttribute("data-dl", "beside");
  else th.removeAttribute("data-dl");
}).observe(th);
watchPane(app);

(window as unknown as { P: unknown }).P = {
  /** The pane as each of the next `n` frames was drawn, `act` done before the first. */
  drawn: (n: number, col: number | null) =>
    new Promise((done) => {
      const out: unknown[] = [];
      const ch = new MessageChannel();
      const next = () => requestAnimationFrame(() => ch.port2.postMessage(0));
      ch.port1.onmessage = () => {
        const w = box(th);
        out.push({ w, pw: th.dataset.pw ?? null, want: paneTokens(w), dl: th.dataset.dl ?? null });
        if (out.length < n) next();
        else done(out);
      };
      next();
      if (col !== null) app.style.setProperty("--col-w", `${col}px`);
    }),
  /** The pane changed and taken out in one task: the width kept is the last one it had in the page. */
  gone: async () => {
    const before = { css: app.style.getPropertyValue("--pane-w"), read: paneWidth() };
    th.setAttribute("data-dl", "x");
    th.remove();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return { before, after: { css: app.style.getPropertyValue("--pane-w"), read: paneWidth() } };
  },
};
