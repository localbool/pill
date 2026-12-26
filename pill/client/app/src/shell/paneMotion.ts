// How a pane moves for a wheel handed on to it (shell/scrollPassThrough.ts takes the wheel from the browser, so what the
// browser would have done with it is done here).
//
// - A trackpad's step moves the pane at once: the fingers are the easing.
// - A mouse's notch is eased (`EASE_MS`), the next one carrying on from the pace the last had reached. At once with less
//   motion asked for (appearance/motion.ts).
// - On WebKitGTK alone, a trackpad's swipe glides on once the fingers lift. That browser makes the glide inside its own
//   scroller and tells the page nothing of it, so a wheel taken from it never gets one. macOS and iPadOS send theirs as
//   more wheels: a glide here would be a second. The numbers are WebKit's own (ScrollAnimationKinetic.cpp): the speed
//   over the last `CAPTURE_MS`, slowing by `FRICTION`, over once a frame moves less than a pixel.
//
// Whatever is under way ends at once with a press, a key or a finger (the caller's `stop`), a wheel the browser keeps (its
// `finish`: what is left of a notch is moved first), a picker holding the page, the pane gone from the page or at its end,
// or the app scrolling the pane itself. It sends no wheels.

/** How long one notch takes (ms): what Chrome takes over the page itself, 167 to 183 measured. */
export const EASE_MS = 180;
/** How a glide slows, a second. */
export const FRICTION = 4;
/** The steps a glide's speed is read from: this long before the last (ms). */
export const CAPTURE_MS = 150;
/** A glide slower than this (px a second) is over: a pixel in a sixtieth. */
export const LEAST_SPEED = 60;
/** The shortest and longest silence taken for the fingers lifted (ms), one and a half times a step's between them. The
 *  lift itself is never told to the page: a step that was only late takes back what the glide had moved (`take`). */
export const QUIET_MS = [20, 80] as const;
/** The least a notch moves (px). Chrome's test protocol says a whole notch of any wheel, a trackpad's few pixels too. */
export const NOTCH_PX = 30;
/** Further than this (px) from where it was put, the pane was scrolled by something else. */
const STILL = 1.5;

export type WheelKind = "notch" | "step";

/** WebKitGTK (the Linux desktop app, Epiphany). */
export const isWebKitGtk = (ua: string): boolean => /Linux/.test(ua) && /AppleWebKit\//.test(ua) && !/Chrom(e|ium)\/|Android/.test(ua);

/**
 * A mouse's notch, or a trackpad's step. `wheelDeltaY` is 120 a notch; WebKit and Chrome write a trackpad's as three
 * times its pixels, a line being 40 of them. WebKitGTK's notch is a line that grows with the window, never 40, so there
 * whatever is not three times is a mouse's, a high resolution wheel's part of a notch too.
 */
export function wheelKind(e: { deltaY: number; deltaMode: number; wheelDeltaY?: number }, gtk: boolean): WheelKind {
  if (e.deltaMode !== 0) return "notch";
  const said = Math.abs(e.wheelDeltaY ?? 0);
  const px = Math.abs(e.deltaY);
  // `wheelDeltaY` is a whole number, cut from the real one.
  if (!said || Math.abs(said - 3 * px) <= 2) return "step";
  if (gtk) return "notch";
  return said % 120 === 0 && px >= NOTCH_PX ? "notch" : "step";
}

/** Moves the pane by `dy` at once. */
export function moveBy(feed: Element, dy: number): void {
  if (typeof (feed as HTMLElement).scrollBy === "function") (feed as HTMLElement).scrollBy({ top: dy, behavior: "instant" });
  else feed.scrollTop += dy;
}

function moveTo(feed: Element, top: number): void {
  if (typeof (feed as HTMLElement).scrollTo === "function") (feed as HTMLElement).scrollTo({ top, behavior: "instant" });
  else feed.scrollTop = top;
}

/** A swipe's speed as its fingers lift (px a second, 0: none to speak of) and the mean time between its steps (ms).
 *  WebKit counts the lift as one more step of no length, a step's time after the last. */
export function swipeSpeed(steps: readonly { at: number; dy: number }[], least = 2): { speed: number; every: number } {
  const n = steps.length;
  const span = n ? steps[n - 1]!.at - steps[0]!.at : 0;
  if (n < least || span <= 0) return { speed: 0, every: 0 };
  const every = span / (n - 1);
  return { speed: (steps.reduce((sum, s) => sum + s.dy, 0) / (span + every)) * 1000, every };
}

/** Where an eased move of `far` px that set out at `pace` (px a ms) is after `t` ms, and its pace then. */
export function easeAt(t: number, far: number, pace: number): { at: number; pace: number } {
  if (t >= EASE_MS) return { at: far, pace: 0 };
  const s = Math.max(0, t) / EASE_MS;
  // Never so fast that it would go past its end, nor off the wrong way.
  const m = Math.sign(pace) === Math.sign(far) ? Math.sign(far) * Math.min(Math.abs(pace * EASE_MS), 3 * Math.abs(far)) : 0;
  return { at: m * s * (1 - s) ** 2 + far * s * s * (3 - 2 * s), pace: (m * (1 - s) * (1 - 3 * s) + 6 * far * s * (1 - s)) / EASE_MS };
}

/** What moves the pane now. `from`: where it set out; `seen`, `height`: where it was last put, and how tall it was. */
type Run = { feed: Element; from: number; seen: number; height: number } & (
  | { kind: "ease"; since: number; far: number; pace: number }
  | { kind: "wait"; last: number; least: number }
  | { kind: "glide"; since: number; last: number; speed: number }
);

export interface PaneMotion {
  /**
   * Moves `feed` by `dy` for one wheel, sent at `at` (its `timeStamp`). `least`: how many steps a swipe has before it
   * glides, more where a trackpad is only guessed at.
   */
  take(feed: Element, dy: number, kind: WheelKind, at: number, least?: number): void;
  /** Ends whatever is under way, where it is. */
  stop(): void;
  /** Ends it, what is left of a notch moved at once: the reader turned the wheel that far. */
  finish(): void;
}

/** One for the page. `glides`: WebKitGTK; `less`: less motion asked for; `held`: a picker holds the page still. */
export function paneMotion(o: { now: () => number; raf: (fn: () => void) => number; caf: (id: number) => void; glides: boolean; less: () => boolean; held: () => boolean }): PaneMotion {
  let run: Run | null = null;
  let frame = 0;
  let steps: { at: number; dy: number }[] = [];
  let stepsOf: Element | null = null;
  // What a swipe is owed: the parts of a pixel WebKitGTK does not scroll by, less what a glide begun too soon has moved.
  let owed = 0;

  const rest = () => {
    if (frame) o.caf(frame);
    frame = 0;
    run = null;
  };
  const stop = () => {
    rest();
    steps = [];
    stepsOf = null;
    owed = 0;
  };
  const again = () => (frame = o.raf(tick));
  // What is left of a move, and what it has moved, are read from where it last put the pane (`seen`), never from where the
  // pane is now: the app may have scrolled it since, to keep the reader's place as something above grew.
  /** What is left of a notch still easing `feed` the way `dy` goes, and its pace. */
  const left = (feed: Element, dy: number) => {
    if (run?.kind !== "ease" || run.feed !== feed || Math.sign(run.far) !== Math.sign(dy)) return { far: 0, pace: 0 };
    return { far: run.from + run.far - run.seen, pace: easeAt(o.now() - run.since, run.far, run.pace).pace };
  };

  /** One step of a swipe on WebKitGTK: moved at once, and watched for the lift. */
  const step = (feed: Element, dy: number, at: number, least: number, early: number) => {
    if (stepsOf !== feed) stop();
    stepsOf = feed;
    steps = steps.filter((s) => at - s.at <= CAPTURE_MS);
    // Turned back, or a swipe of its own: nothing owed the way it went before.
    const on = Math.sign(steps.at(-1)?.dy ?? 0) === Math.sign(dy);
    steps.push({ at, dy });
    const want = on ? dy + owed - early : dy;
    const was = feed.scrollTop;
    if (Math.sign(want) === Math.sign(dy)) moveBy(feed, want);
    const top = feed.scrollTop;
    owed = want - (top - was);
    // More than a part of a pixel short, the way it goes: the pane is at its end, and owes nothing.
    if (Math.sign(owed) === Math.sign(dy) && Math.abs(owed) >= 1) owed = 0;
    run = { kind: "wait", feed, from: 0, seen: top, height: feed.scrollHeight, last: o.now(), least };
    again();
  };

  function tick(): void {
    frame = 0;
    const r = run;
    if (!r) return;
    const { feed } = r;
    if (!feed.isConnected || o.held()) return stop();
    const top = feed.scrollTop;
    const height = feed.scrollHeight;
    const off = top - r.seen;
    if (Math.abs(off) > STILL) {
      // The page kept what is read in place as something above it grew (thread/virtual.ts): the move goes on from there.
      // Anything else that scrolled it has it now.
      if (Math.abs(off - (height - r.height)) > STILL) return stop();
      r.from += off;
    }
    r.seen = top;
    r.height = height;
    const now = o.now();
    if (r.kind === "wait") {
      const { speed, every } = swipeSpeed(steps, r.least);
      if (now - r.last < Math.min(QUIET_MS[1], Math.max(QUIET_MS[0], 1.5 * every))) return void again();
      // Too slow to glide, or too few steps yet: they still count, should the swipe go on.
      if (Math.abs(speed) < LEAST_SPEED) return rest();
      // From the moment the fingers lifted, so the silence it took to tell is no pause in the way it goes.
      run = { kind: "glide", feed, from: top, seen: top, height, since: r.last + every, last: r.last, speed };
      return tick();
    }
    let to: number;
    let over: boolean;
    if (r.kind === "ease") {
      to = r.from + easeAt(now - r.since, r.far, r.pace).at;
      over = now - r.since >= EASE_MS;
    } else {
      const slowed = Math.exp((-FRICTION * Math.max(0, now - r.since)) / 1000);
      to = r.from + (r.speed / FRICTION) * (1 - slowed);
      over = Math.abs(r.speed * slowed) < LEAST_SPEED;
    }
    const end = Math.max(0, Math.min(height - feed.clientHeight, to));
    moveTo(feed, end);
    r.seen = feed.scrollTop;
    if (over || end !== to) return stop();
    again();
  }

  return {
    take(feed, dy, kind, at, least = 2) {
      const was = left(feed, dy);
      // Still the same swipe, its glide begun a little soon: what that moved is part of this step.
      const early = run?.kind === "glide" && run.feed === feed && o.now() - run.last <= QUIET_MS[1] ? run.seen - run.from : 0;
      rest();
      if (kind === "notch" && !o.less()) {
        stop();
        const top = feed.scrollTop;
        run = { kind: "ease", feed, from: top, seen: top, height: feed.scrollHeight, since: o.now(), far: was.far + dy, pace: was.pace };
        again();
      } else if (kind === "step" && o.glides) step(feed, was.far + dy, at, least, early);
      else moveBy(feed, was.far + dy);
    },
    stop,
    finish() {
      if (run?.kind === "ease" && run.feed.isConnected) moveBy(run.feed, run.from + run.far - run.seen);
      stop();
    },
  };
}
