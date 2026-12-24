// What a button that answers a press says, and when (ruling 31; K21): pressed, its `after` word ("Opened", "Asked")
// for two seconds; while what it sent is out, its `busy` word ("Checking") until the answer or 15 seconds, waiting with
// the focus kept; then its label again. Its width is held from the press until its label returns, so nothing beside it
// moves while its word changes, and a label that changes later is never squeezed (Review 1, P2-4). Pure, with its own
// clock, so test/kit-press.test.mjs drives it; `PressPill` in settings/Form.tsx draws it.

import { AFTER_MS, WAIT_MS } from "./say";
import type { Clock } from "./toastModel";

export interface PressState {
  /** What it says in place of its label, or null for its label. */
  word: string | null;
  /** What it sent is out: a further press does nothing, and it is dimmed by aria-disabled, keeping the focus. */
  waiting: boolean;
  /** Its width is held: from a press until its label returns. */
  held: boolean;
}

const REST: PressState = { word: null, waiting: false, held: false };

export function createPressModel(onChange: (s: PressState) => void, clock: Clock = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) }) {
  let state: PressState = REST;
  let timer: unknown;
  let press = 0;
  const put = (s: PressState) => {
    state = s;
    onChange(state);
  };
  // The press whose answer is still awaited: an answer settles it once, the first of its answer and 15 seconds.
  let awaited = 0;
  const settle = (n: number, after?: string) => {
    if (n !== press || n !== awaited) return;
    awaited = 0;
    clock.clear(timer);
    if (after) {
      put({ word: after, waiting: false, held: true });
      timer = clock.set(() => n === press && put(REST), AFTER_MS);
    } else put(REST);
  };
  return {
    state: () => state,
    /**
     * A press: runs `run` unless it waits already. A promise it returns holds the busy word until it settles (or 15
     * seconds); then the after word, if any, for two seconds. Returns whether the press ran.
     */
    press(run: () => unknown, words: { after?: string; busy?: string } = {}): boolean {
      if (state.waiting) return false;
      const n = ++press;
      awaited = n;
      clock.clear(timer);
      const got = run();
      if (words.busy && got instanceof Promise) {
        put({ word: words.busy, waiting: true, held: true });
        timer = clock.set(() => settle(n, words.after), WAIT_MS);
        void got.then(
          () => settle(n, words.after),
          () => settle(n, words.after),
        );
      } else settle(n, words.after);
      return true;
    },
    /** Back to rest at once (the control is going). */
    stop() {
      press++;
      clock.clear(timer);
      put(REST);
    },
  };
}
