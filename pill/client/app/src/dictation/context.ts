// Where a recording is spoken from: the thread and project the hub is told,
// so it adds the names of the projects seen from there to the vocabulary.
// Pure: the screen is handed in, so tests need no page.

export interface SpokenFrom {
  project?: string;
  thread?: string;
}

/** What a caller says: its target, and whether that target is all there is (`scoped`: never the screen's). */
export interface SpokenFromArgs extends SpokenFrom {
  scoped?: boolean;
}

/** The screen as `route.ts` has it: only what is read here. */
export interface PlaceLike {
  project: string | null;
  screen: { kind: string; id?: string };
}

const THREAD_ID = /^thr_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const PROJECT_ID = /^prj_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** A thread's id, or nothing: anything else (an ask's id, a name) is not one. */
export const validThread = (v: unknown): string | undefined => (typeof v === "string" && THREAD_ID.test(v) ? v : undefined);

/** A project's id, or nothing. */
export const validProject = (v: unknown): string | undefined => (typeof v === "string" && PROJECT_ID.test(v) ? v : undefined);

const of = (project: string | undefined, thread: string | undefined): SpokenFrom => ({ ...(project ? { project } : {}), ...(thread ? { thread } : {}) });

/**
 * Where a mic is: the thread and project its caller gives, else, given neither, the screen it is on. A caller's own
 * target is never mixed with the screen's; a `scoped` caller (an ask, a note on one) never falls back to the screen,
 * so a target with no project or thread is spoken from nowhere in particular rather than from whatever is open.
 */
export function spokenFromOf(args: SpokenFromArgs, here: () => PlaceLike): SpokenFrom {
  const project = validProject(args.project);
  const thread = validThread(args.thread);
  if (args.scoped || project || thread) return of(project, thread);
  const p = here();
  return of(validProject(p.project), p.screen.kind === "thread" ? validThread(p.screen.id) : undefined);
}

/** What Play aloud does once it has read to the end, by what it was given. */
export interface PlayAloudPlan {
  /** Whether it listens for an answer: only where an answer has somewhere to go. */
  listenAfter: boolean;
  /** The thread a spoken answer is sent into, when it is not handed to `onAnswer`. */
  sendTo?: string;
  /** Where the answer is spoken from, for the vocabulary alone. */
  from: SpokenFromArgs;
}

/**
 * `thread` is where an answer is sent; `from` only where it is spoken from (an ask's thread and project), which
 * never makes it listen nor send anything.
 */
export function playAloudPlan(props: { thread?: string; from?: SpokenFrom; onAnswer?: unknown }): PlayAloudPlan {
  const listenAfter = !!(props.onAnswer || props.thread);
  const sendTo = props.onAnswer ? undefined : props.thread || undefined;
  const from: SpokenFromArgs = props.from ? { ...props.from, scoped: true } : props.thread ? { thread: props.thread } : {};
  return { listenAfter, ...(sendTo ? { sendTo } : {}), from };
}
