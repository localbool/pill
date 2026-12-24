import { Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";

/**
 * The page's one place for words said to a screen reader: a move by Alt+arrows in the rail or the sidebar, a queued
 * message moved, a rename refused (in the sidebar or the thread's title), an update offered, a composer that cannot send
 * yet and its notes (a send, a handoff or a place refused; still sending; dictation), a turn that failed while open,
 * "Loading earlier…", an icon picture refused, a held secret send. Mounted once, in `App`, outside the rail (`.rail`),
 * the column (`.col`) and every pane that holds controls. A part that keeps a live region of its own (ui-sdk's
 * `TriggerMenuStatus`, the @ list's count) is drawn on the page's body instead, marked `data-announcer` so it is kept
 * live as this is.
 *
 * Why apart: a modal (ui-sdk) makes the page behind it inert, but keeps every live region and its ancestors live so
 * what they say is still heard. A live region inside `.col` kept `.col` itself live, so a control drawn into it while
 * the modal was open (a fold opened, "All N") was never inert; and a control inside a live region is never made
 * inert at all. Here the containers hold no live region, and each goes inert whole.
 *
 * Beside ui-sdk's own regions: ui-sdk says what its parts do (a chip inserted, "Inserted attachment, uploading <name>")
 * from two regions of its own on the page's body (`[data-ui-sdk-announcer]`), which its public API cannot route here
 * (`setAnnouncer` is internal). They are kept apart, each said once, and both kept live beside a modal (`KEEP_LIVE`).
 */
interface Said {
  text: string;
  n: number;
}

const [polite, setPolite] = createSignal<Said | null>(null, { ownedWrite: true });
const [urgent, setUrgent] = createSignal<Said | null>(null, { ownedWrite: true });
/** How long words stay in the region once said (a reader that walks the page later does not meet stale ones). */
export const SAID_MS = 10_000;
let n = 0;
let politeTimer: ReturnType<typeof setTimeout> | undefined;
let urgentTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Says `text` to a screen reader: politely, or at once (`urgent`, a refusal). The same words said twice are heard twice
 * (each is drawn anew). Empty words say nothing.
 */
export function announce(text: string, opts?: { urgent?: boolean }): void {
  const words = text.trim();
  if (!words) return;
  const said = { text: words, n: ++n };
  if (opts?.urgent) {
    clearTimeout(urgentTimer);
    setUrgent(said);
    urgentTimer = setTimeout(() => setUrgent(null), SAID_MS);
  } else {
    clearTimeout(politeTimer);
    setPolite(said);
    politeTimer = setTimeout(() => setPolite(null), SAID_MS);
  }
}

/** The regions themselves: there from the first paint, empty until something is said. */
export function Announcer(): JSX.Element {
  return (
    <div class="sr" data-announcer="">
      <p role="status" aria-live="polite" data-announcer="polite">
        <Show when={polite()} keyed>
          {(s) => <span>{s.text}</span>}
        </Show>
      </p>
      <p role="alert" aria-live="assertive" data-announcer="urgent">
        <Show when={urgent()} keyed>
          {(s) => <span>{s.text}</span>}
        </Show>
      </p>
    </div>
  );
}
