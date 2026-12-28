// What xterm.js's DOM renderer asks of the browser beyond the rows themselves, asked only when something changed.
//
// - Its own sheets: it writes them whole into `<style>` elements on the page at every size its pane takes, the same words
//   as before. A sheet written is one the browser reads the whole app's rules for again (30ms a time, 130ms on a slow
//   phone, whatever it changed): the deck, Find's bar and Split each did it on every press. The same words are left alone.
// - The selection's two colours, in the same sheet: Find has another for the match it is on (`TerminalView.tsx`
//   `markFinding`), so they are said on the selection's own layer, where nothing but it is drawn again. Which of the two
//   it is, too: xterm.js says it as `.focus … div`, and every row is a div, so each was styled again as the keyboard
//   came and went.
// - The cursor's blink: a CSS animation of a border or a shadow is styled again on every frame, a terminal left alone
//   too. Here it is two steps a second (`terminal.css` has its own animation off, and `[data-blinked]`).

import { lessMotion, onMotion } from "../appearance/motion";

/** Half a blink: on this long, then off as long. */
export const BLINK_MS = 500;

const ON = "--tm-sel-on";
const OFF = "--tm-sel-off";
/** Set with the keyboard in the terminal alone. */
const NOW = "--tm-sel";

/**
 * xterm.js's sheet with the selection's colours taken out, and those colours: `on` with the keyboard in the terminal,
 * `off` without. A sheet with none (or written in a way not known here) is given back as it is.
 */
export function selectionApart(css: string): { css: string; on?: string; off?: string } {
  let on: string | undefined;
  let off: string | undefined;
  const out = css.replace(/(\.focus)?( \.xterm-selection div \{ position: absolute; background-color: )([^;{}]+);/g, (_all, focus: string | undefined, rule: string, color: string) => {
    if (focus) on = color;
    else off = color;
    return focus ? `.focus .xterm-selection { ${NOW}: var(${ON});` : `${rule}var(${NOW}, var(${OFF}));`;
  });
  return { css: out, on, off };
}

/** xterm.js's sheets in `host` written only when their words change. Again after its renderer is made anew: it has new ones. */
export function steadySheets(host: HTMLElement): void {
  const text = Object.getOwnPropertyDescriptor(Node.prototype, "textContent");
  if (!text?.get || !text.set) return;
  for (const sheet of host.querySelectorAll<HTMLStyleElement>(".xterm-screen style")) {
    if (Object.hasOwn(sheet, "textContent")) continue;
    let now = text.get.call(sheet) as string;
    const write = (css: string) => {
      const next = selectionApart(css);
      const layer = sheet.parentElement?.querySelector<HTMLElement>(".xterm-selection");
      if (next.on) layer?.style.setProperty(ON, next.on);
      if (next.off) layer?.style.setProperty(OFF, next.off);
      if (next.css !== now) text.set!.call(sheet, (now = next.css));
    };
    Object.defineProperty(sheet, "textContent", { configurable: true, get: () => now, set: (css: unknown) => write(String(css ?? "")) });
    write(now);
  }
}

/**
 * The cursor drawn in `host` blinks, while `may()`. A row drawn again has a new cursor, on: `drawn` says one was, and it
 * stays on for a whole step from then, so it is never off while someone types. With less motion asked for it stands still,
 * and on. Returns what stops it.
 */
export function blinking(host: HTMLElement, may: () => boolean): { drawn(): void; stop(): void } {
  let last = 0;
  const stands = onMotion((less) => {
    if (less) host.querySelector("[data-blinked]")?.removeAttribute("data-blinked");
  });
  const step = setInterval(() => {
    if (!may() || lessMotion() || performance.now() - last < BLINK_MS - 20) return;
    host.querySelector(".xterm-rows .xterm-cursor-blink")?.toggleAttribute("data-blinked");
  }, BLINK_MS);
  return { drawn: () => void (last = performance.now()), stop: () => (clearInterval(step), stands()) };
}
