// Work a screen does not need for its first frame (a list read again, a page asked for ahead of a key): run once that
// frame is on screen, so it never stands in the frame's way.

/** A page in the background paints nothing: the work waits this long instead, never for good. */
const HIDDEN_MS = 300;

/** Runs `fn` once what is drawn now is on screen; the returned call takes it back. At once where there are no frames. */
export function afterPaint(fn: () => void): () => void {
  if (typeof requestAnimationFrame !== "function") {
    fn();
    return () => {};
  }
  let done = false;
  let task: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    if (done) return;
    stop();
    fn();
  };
  // A frame's callback runs before that frame is painted: the task after it is the first with it on screen.
  const frame = requestAnimationFrame(() => (task = setTimeout(run, 0)));
  const late = setTimeout(run, HIDDEN_MS);
  const stop = () => {
    done = true;
    cancelAnimationFrame(frame);
    clearTimeout(task);
    clearTimeout(late);
  };
  return stop;
}
