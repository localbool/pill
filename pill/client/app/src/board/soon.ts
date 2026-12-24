// A call made soon, at most once a window: the first call arms it, and the
// calls after it ride along until it fires. None puts the fire off, so a
// board under steady traffic still refreshes on time (a debounce reset by
// every frame would never fire). Pure, with the clock passed in for tests.

export interface Clock {
  set(fn: () => void, ms: number): unknown;
  clear(timer: unknown): void;
}

export const timers: Clock = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export interface Soon {
  /** Arms the call `wait` from now, unless it is armed already. */
  (): void;
  /** Disarms it. */
  cancel(): void;
  readonly armed: boolean;
}

export function soon(fn: () => void, wait: number, clock: Clock = timers): Soon {
  let timer: unknown = undefined;
  let armed = false;
  const fire = () => {
    armed = false;
    timer = undefined;
    fn();
  };
  const call = (() => {
    if (armed) return;
    armed = true;
    timer = clock.set(fire, wait);
  }) as Soon;
  call.cancel = () => {
    if (armed) clock.clear(timer);
    armed = false;
    timer = undefined;
  };
  Object.defineProperty(call, "armed", { get: () => armed });
  return call;
}
