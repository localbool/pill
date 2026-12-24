// A deliverable Expanded (DELIVERABLES_UNIFIED_SPEC 2.1, 2.2): the pane is the file, at `#/deliverable/<id>` (Compare at
// `…/compare`, a revision at `?rev=`, a note at `?note=`), and a page an agent made before the terms were locked at
// `#/page/<id>`, opened as the Markdown deliverable it is (16.2). On a phone it is the file's Full screen. Back goes
// where it was opened from; "Show beside the thread" puts it back beside its thread. While it is mounted the app's
// sidebar is held folded for focus (desktop and tablet; `holdSidebarFocus`, never kept), and the bar's start has its
// toggle; Back, or leaving any other way, lets go and the sidebar is as the member kept it.

import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onCleanup, onSettled } from "solid-js";
import { go, goBack, leaveCheckInFlight, onLeave, parentOf, phone, place, previousPlace, replacePlace, setUpPlace, stepInFlight, type Place } from "../route";
import { backLabelFor, liveNames } from "../shell/backLabel";
import { shownPlace } from "../shell/shownPlace";
import { toast } from "../kit/Toast";
import { copyText } from "../clipboard";
import { besideOf, openBeside, sameTarget } from "../thread/besideStore";
import { morph, type FilePlace } from "../shell/morph";
import { behind, cardIn, coverUntilDrawn, dropBehind, landed } from "../shell/behind";
import { pullAway, type Puller } from "../kit/pullAway";
import { markSwipeBackCommitted } from "../shell/spatialTransition";
import { ReaderTrouble } from "../files/ReaderTrouble";
import { deliverableReason } from "./hubBridge";
import type { DeliverablePlacement } from "./adapterContract";
import type { DeliverableTarget, DlvViewPhase } from "./DeliverableView";
import { holdDlvEdge, type DlvEdgeKind } from "./dlvEdgeRoot";
import { SharedSurface } from "./sharedSurface";
import type { DeliverableSaveCheck } from "./DeliverableSurface";
import type { DeliverableRecord } from "./types";
import { useViews } from "../views/data";
import { deliverablePinState, pinOf } from "../views/model";
import { toggleDeliverablePin, unpinRow } from "../views/pins";
import { holdSidebarFocus, sidebarOff, toggleSidebar } from "../shell/SidebarResize";
import { isPopoutWindow } from "../shell/popout";

/** How long a landed file waits, out of sight, for the screen to say it may be left: past it, it is seen again while it asks. */
const LEAVE_MS = 60;

export function DeliverablePage(props: { id: string; page?: boolean; rev?: string; compare?: string; view?: "compare"; note?: string }): JSX.Element {
  // A pop-out window (Wave N3) is this file alone: no Back out of it, no thread beside it, no screen above it.
  const pop = isPopoutWindow();
  const [record, setRecord] = createSignal<DeliverableRecord | null>(null, { ownedWrite: true });
  /** The surface's close steps, for a file pulled away: its own Close and Back run them themselves. */
  let check: (() => Promise<boolean>) | null = null;
  /** Its save state: null when nothing in it is unsaved. */
  let save: DeliverableSaveCheck | null = null;
  // Canvas first: the sidebar folds while the file is Expanded, back as it was once it is left (a phone keeps its drawer).
  onCleanup(holdSidebarFocus());
  // Where the file is (sharedSurface.tsx says it again as it is handed here already drawn), and with it the window's
  // edge (`data-u-dlv-edge`, sidebar-ux.css): folded, no strip and no room for one while the bar's own toggle is drawn
  // (DeliverableSurface draws it on `appSidebar` below, outside a phone's placement), no room while it opens, the strip
  // as ever once it failed (its trouble has no toggle). A pop-out and a phone have no column to fold. Let go as the page
  // goes, at once: never left on the root while the surface waits, parked, for its next host (`HANDOFF_MS`).
  const [viewPhase, setViewPhase] = createSignal<DlvViewPhase>("opening", { ownedWrite: true });
  const edgeKind = createMemo<DlvEdgeKind | null>(() => (pop || phone() ? null : viewPhase() === "ready" ? "toggle" : viewPhase() === "opening" ? "opening" : null));
  createEffect(edgeKind, (kind) => (kind ? holdDlvEdge(kind) : undefined));
  const target = (): DeliverableTarget => (props.page ? { kind: "page", page: props.id } : { kind: "deliverable", id: props.id, rev: props.rev ?? null, compare: props.compare ?? null });
  const placement = (): DeliverablePlacement => (props.view === "compare" ? "compare" : phone() ? "mobile" : "fullpage");
  const here = () => place().screen as Extract<ReturnType<typeof place>["screen"], { kind: "deliverable" }>;
  const thread = () => record()?.thread ?? null;
  // Pin to sidebar (Sidebar Pages S4): on its own project's sidebar, or Home's for a file of no project. A page an
  // agent made before the terms were locked is no Deliverable to pin.
  const views = useViews();
  const pinScope = () => record()?.project ?? null;
  const pin = () => (props.page || !record() ? null : pinOf(views(), props.id, pinScope()));
  const sidebarPin = () => {
    const r = record();
    if (props.page || !r) return null;
    return deliverablePinState(pin(), r.archived);
  };
  /** Up from a Deliverable opened from outside (a link, a reload): its thread when it has one, else the screen above. */
  const up = (): Place | null => {
    const t = thread();
    return t ? { project: shownPlace().project, screen: { kind: "thread", id: t } } : parentOf(shownPlace());
  };
  let pull: Puller | null = null;
  const stepBack = () => void goBack(up());
  /** Back goes where it was opened from (a thread, Files, a notice, an ask), else up. */
  const back = () => {
    const to = previousPlace() ?? up();
    // Back to the thread that has it beside: the file goes back into its panel, as one move (`shell/morph.ts`).
    const from = placement();
    const t = to?.screen.kind === "thread" ? to.screen.id : null;
    if (t && from !== "mobile" && sameTarget(besideOf(t)?.target, target())) morph(from as FilePlace, "panel", stepBack, page?.querySelector<HTMLElement>("section.dlv"));
    // An iPad has no room for it beside: it goes back into its card there, as a finger takes it (a phone's Back slides).
    else if (!(t && from === "fullpage" && behind(props.id) && pull?.land())) stepBack();
  };
  // Every Back with nothing behind it (the header's, a swipe, Android's, the keys) climbs to the same thread.
  createEffect(
    () => ({ up: up(), at: shownPlace() }),
    ({ up, at }) => {
      // A pop-out has no screen above it: its Back climbs nowhere.
      if (pop) return;
      setUpPlace(up, at);
      // Taken back with the screen (or before it says another): never left standing for an address no screen shows.
      return () => setUpPlace(null, at);
    },
  );
  /** What Back says: the place it lands, by name ("Back to Files", "Back to <thread>"). */
  const backLabel = () => backLabelFor(previousPlace() ?? up(), liveNames);
  // Expanded and Compare turned into each other replace the entry: Back never walks through views (2.2).
  const onPlacement = (p: DeliverablePlacement) => {
    if (p === "compare" || p === "fullpage") return replacePlace({ project: place().project, screen: { ...here(), ...(p === "compare" ? { view: "compare" as const } : { view: undefined }) } });
    if (p === "panel") {
      const t = thread();
      if (!t) return;
      // Beside its thread it is the same shared surface (2.3): the same mount.
      void openBeside(t, { target: target(), rev: props.rev ?? null }).then((ok) => ok && go({ project: place().project, screen: { kind: "thread", id: t } }, { replace: true }));
    }
  };
  // A finger can pull it away, on a phone and an iPad, back to where it stood on the screen it was opened from, which is
  // seen behind it as it goes (`shell/behind.ts`). Back is then played by the finger already.
  let page: HTMLElement | undefined;
  onSettled(() => {
    if (!page || pop) return;
    const el = page;
    const stop = (pull = pullAway(el, {
      held: () => el.querySelector<HTMLElement>("section.dlv"),
      under: () => behind(props.id),
      home: () => cardIn(behind(props.id)?.el, props.id),
      unsaved: () => !!save && save() !== null,
      steps: async () => !check || (await check()),
      leave: async (carried) => {
        // Left another way while its close steps ran: that move is the one made.
        if (!el.isConnected) return true;
        // What shows it landed is put up as the screen is truly left, never before a guard of its own has let it go.
        let left = false;
        const off = onLeave(() => {
          left = true;
          if (!carried) return;
          const seen = behind(props.id);
          // The picture stays over the frame until the file's card in it has been drawn again: with none in it (a file
          // opened from a menu, the drawer or Search) there is nothing to wait for.
          if (seen && cardIn(seen.el, props.id)) coverUntilDrawn(seen, el.closest(".bd") ?? document.body, props.id);
          if (phone()) markSwipeBackCommitted();
          landed();
        });
        try {
          stepBack();
          for (const until = performance.now() + LEAVE_MS; !left && leaveCheckInFlight() && performance.now() < until; ) await new Promise((r) => setTimeout(r, 8));
        } finally {
          off();
        }
        return left || stepInFlight();
      },
    }));
    return () => (stop(), (pull = null), dropBehind(props.id));
  });
  return (
    <section class="main dlv-page" aria-label={record()?.name ?? "Deliverable"} ref={(el: HTMLElement) => (page = el)}>
      {/* The app's one shared surface (sharedSurface.tsx): from beside the thread, and back, it is the same mount. */}
      <SharedSurface
        target={target()}
        placement={placement()}
        onPlacementChange={onPlacement}
        // Back runs the surface's close steps first (unsaved Office edits saved): the thread's panel takes the file.
        onClose={pop ? undefined : back}
        closeCheck={(c) => (check = c)}
        saveCheck={(c) => (save = c)}
        backLabel={backLabel()}
        context="page"
        note={props.note ?? null}
        notesOpen={!!props.note}
        canShowBeside={!pop && !phone() && !!thread()}
        onOpenThread={thread() ? () => go({ project: place().project ?? record()?.project ?? null, screen: { kind: "thread", id: thread()! } }) : undefined}
        onPickRevision={(r, opts) => replacePlace({ project: place().project, screen: { ...here(), rev: opts?.latest ? undefined : String(r.seq) } })}
        onCopyLink={() => void copyText(shareableHref(location.href)).then((ok) => toast(ok ? "Copied" : "Copying did not work. Select it and copy by hand."))}
        onSaid={(w) => toast(w)}
        onLoaded={(l) => setRecord(l.deliverable)}
        onPhase={setViewPhase}
        // A pop-out has no sidebar to fold (Wave N3).
        appSidebar={pop || phone() ? null : { open: !sidebarOff(), onToggle: toggleSidebar }}
        sidebarPin={sidebarPin()}
        onToggleSidebarPin={(pinned) => void toggleDeliverablePin(views, props.id, pinScope(), pinned)}
        onUnpinSidebar={pin() ? () => void unpinRow(pin()!) : undefined}
        // What went wrong, in its own words, with Try again; a file that is gone says so, with Back (13). A reason only a
        // deliverable has (a revision read where the hub is reached directly, a snapshot) is said, not the connection.
        fallback={(why, retry, file) => <ReaderTrouble why={why} reason={deliverableReason(why)} file={file} onRetry={retry} back={{ label: backLabel(), run: back }} />}
      />
    </section>
  );
}

/** The page's address as a link to share: never a pop-out's (`?popout=1`), so it opens the app itself anywhere. */
export function shareableHref(href: string): string {
  try {
    const url = new URL(href);
    url.searchParams.delete("popout");
    return url.toString();
  } catch {
    return href;
  }
}

export default DeliverablePage;
