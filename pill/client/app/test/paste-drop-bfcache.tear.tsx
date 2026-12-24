// A real-DOM model test (anomalyco/tear, `*.tear.tsx`, @anomaly/tear-browser) of where a paste outside every field
// goes (`src/thread/strayPaste.ts`: `takeStrayPastes`, `usedLast`, `pasteTaker`), of the pictures a paste is still
// making when their composer goes (`attach/webkitImagePaste.ts`'s ghost paste, `RichEditor.uploadPending`), and of the
// page leaving and coming back from the back-forward cache (`drafts.ts`'s `pageshow` reread, `seen.ts`'s `pagehide`
// save, the composer's `pagehide` flush), in headless Chromium: real `ClipboardEvent`s, real `beforeinput`, real
// clicks, real layout (`getClientRects`, `display: none`), real `StorageEvent`s and `PageTransitionEvent`s.
//
// Mounted as the smallest slice of the composer (`Composer.tsx` needs the whole app and its sync engine to mount):
// three composers, each the real `RichEditor` in a `<form>` box wired to the real `strayPaste.ts` exactly as
// `Composer.tsx` wires it (its `PasteTaker`: `box`, `ready` = not editing a queued message, `take` -> `field.upload`,
// `takePending` -> `field.uploadPending`; `usedLast` on a press or the focus in the box; `chips` off while editing; the
// draft flushed on `pagehide`), a Draft mark reading `draftOf` (as the sidebar does), and `seen.ts`'s `readThread`.
// The sync engine is never started: an upload that reaches it fails at once (`the()`: "not started", said through
// `onError`), which is how an upload is counted. WebKit's HDR screenshot (a paste whose types say `Files` with no file)
// cannot be made in Chromium's clipboard, so that one paste's `DataTransfer` has its `types` read as WebKit gives them;
// the picture then comes on the trap's `beforeinput` (`insertFromPaste` markup), as WebKit hands it over.
//
// What it holds the code to:
//   - stray-paste-target: a paste outside every field goes to the composer last used if it is on the page, shown
//     (laid out and visible) and takes files now, else the newest such one, else nowhere; never to one hidden,
//     unmounted, or editing a queued message.
//   - late-paste-dropped: a pasted picture still being made when its composer goes (unmounted, or a queued message
//     edited in it) is never uploaded; one whose composer is only hidden meanwhile still is (its chip stands).
//   - bfcache-no-dup-listeners: a page shown again from the back-forward cache (`pageshow`, `persisted`) reads the
//     drafts again exactly once (another tab's writes while it was away are drawn), a first `pageshow` reads nothing
//     again, a live `storage` event once; each `pagehide` flushes each mounted composer exactly once.
//   - pagehide-kept: what was read of a thread is on the device once the page is hidden, before its save timer.
//
// Planted bug (`--plant-bug`): `visibility-hidden`, a composer pane hidden with `visibility: hidden` instead of
// `display: none` (as a kept-alive pane might be): still laid out, so `getClientRects()` finds it and a stray paste
// goes to a composer the member cannot see.
//
//   bash pill/scripts/tear-browser.sh test test/paste-drop-bfcache.tear.tsx --runs 40
//   bash pill/scripts/tear-browser.sh test test/paste-drop-bfcache.tear.tsx --plant-bug

import { assert, choice, env, test, type Choice } from "@anomaly/tear/mbt";
import { browser, type MountContext } from "@anomaly/tear-browser";
import { render } from "@solidjs/web";
import { Show, createEffect, createSignal, onCleanup, untrack } from "solid-js";
import type { Row } from "@pill/sync";
import { RichEditor, type EditorApi } from "../src/thread/RichEditor";
import { takeStrayPastes, usedLast, type PasteTaker } from "../src/thread/strayPaste";
import { draftOf, keepDraft, newDraftKey } from "../src/drafts";
import { readThread } from "../src/seen";

const BUG = "visibility-hidden";
const IDS = ["a", "b", "c"] as const;
type Id = (typeof IDS)[number];
type Then = "none" | "unmount" | "edit" | "hide";
const THENS: readonly Then[] = ["none", "unmount", "edit", "hide"];
const WRITES = ["one", "two", ""] as const;
const HOME_KEY = "pill:draft:new:home";
const SEEN_KEY = "pill.seen.threads";
const THREAD = "thr_r";

type UiA =
  | { kind: "mount" | "unmount" | "hide" | "show" | "edit" | "unedit" | "use"; id: Id }
  | { kind: "paste" }
  | { kind: "ghost"; picture: boolean; then: Then; to: Id | null }
  | { kind: "read"; n: number }
  | { kind: "write"; words: string; live: boolean }
  | { kind: "pagehide" }
  | { kind: "pageshow"; persisted: boolean };
type Act = { ui: UiA } | ReturnType<typeof env.advance>;

interface Delivery {
  to: Id;
  how: "take" | "pending";
  connected: boolean;
  visible: boolean;
  ready: boolean;
}
interface Snap {
  ok: boolean;
  deliveries: Delivery[];
  uploads: Record<Id, number>;
  flushes: Record<Id, number>;
  reads: number;
  home: string;
  seen: number | null;
}

interface Comp {
  mounted: boolean;
  hidden: boolean;
  editing: boolean;
}
interface State {
  c: Record<Id, Comp>;
  /** The composers taking stray pastes, oldest first (`takeStrayPastes`' order). */
  order: Id[];
  last: Id | null;
  deliveries: string[];
  uploads: Record<Id, number>;
  flushes: Record<Id, number>;
  /** A ghost paste waiting for its picture (the trap armed). */
  armed: boolean;
  /** The page is in the back-forward cache (after `pagehide`, before `pageshow`). */
  away: boolean;
  /** Another tab's draft of `new:home` as the device keeps it, and as this page draws it. */
  store: string;
  home: string;
  reads: number;
  /** What was read of the thread, and what the device keeps of it. */
  readN: number;
  savedN: number | null;
  saveDue: boolean;
  did: string[];
}

const eligible = (s: State, id: Id, ignoreHidden = false) => s.c[id].mounted && (ignoreHidden || !s.c[id].hidden) && !s.c[id].editing;
/** Where a stray paste goes now, as `pasteTaker` says it should. */
function target(s: State, ignoreHidden = false): Id | null {
  if (s.last && eligible(s, s.last, ignoreHidden)) return s.last;
  return [...s.order].reverse().find((id) => eligible(s, id, ignoreHidden)) ?? null;
}
function unmount(s: State, id: Id) {
  s.c[id].mounted = false;
  s.order = s.order.filter((x) => x !== id);
  if (s.last === id) s.last = null;
}

export default test<Act, State>({
  id: "paste-drop-bfcache",
  bug: BUG,
  maxSteps: 10,
  // Floors from seeds 1..12 at --runs 40 (floor(min - 300*sqrt(p(1-p)/40))). Collected but not required, their minimum
  // holding no floor above 0: bfcache-restore (min 15%), hidden-skipped, ghost-then-unmount, ghost-then-edit (17.5%),
  // ghost-armed, write-while-away, paste-to-last-used, restored-stale-draft, ghost-nowhere, seen-kept-on-hide.
  cover: {
    "a-composer-hidden": 23,
    remount: 19,
    "storage-live": 19,
    "paste-to-newest": 10,
    "ghost-then-none": 8,
    "first-pageshow": 4,
    pagehide: 2,
    "paste-nowhere": 2,
    "ghost-then-hide": 1,
  },
  hosts: {
    ui: browser<void, UiA, Snap>({
      build: { vite: { excludePlugins: ["pill-build-stamp", "pill-whats-new-feeds", "pill-brotli-assets"] } },
      viewport: { width: 640, height: 520 },
      act: async (page, a) => {
        type W = { __pd: { set: (id: Id, k: string, v: boolean) => void; paste: () => void; ghost: (picture: boolean, then: Then, to: Id | null) => void } };
        switch (a.kind) {
          case "mount":
          case "unmount":
            return page.evaluate(([id, v]) => (window as unknown as W).__pd.set(id as Id, "mounted", v as boolean), [a.id, a.kind === "mount"] as const);
          case "hide":
          case "show":
            return page.evaluate(([id, v]) => (window as unknown as W).__pd.set(id as Id, "hidden", v as boolean), [a.id, a.kind === "hide"] as const);
          case "edit":
          case "unedit":
            return page.evaluate(([id, v]) => (window as unknown as W).__pd.set(id as Id, "editing", v as boolean), [a.id, a.kind === "edit"] as const);
          case "use":
            await page.click(`#msg-${a.id}`);
            return null;
          case "paste":
            return page.evaluate(() => (window as unknown as W).__pd.paste());
          case "ghost":
            return page.evaluate(([p, t, to]) => (window as unknown as W).__pd.ghost(p as boolean, t as Then, to as Id | null), [a.picture, a.then, a.to] as const);
          case "read":
            return page.evaluate(([thread, n]) => (window as unknown as { __pd: { read: (t: string, n: number) => void } }).__pd.read(thread as string, n as number), [THREAD, a.n] as const);
          case "write":
            return page.evaluate(
              ([key, words, live]) => {
                const old = localStorage.getItem(key as string);
                if (words) localStorage.setItem(key as string, words as string);
                else localStorage.removeItem(key as string);
                // Another tab's write reaches a live page as a `storage` event; a page in the back-forward cache hears nothing.
                if (live) window.dispatchEvent(new StorageEvent("storage", { key: key as string, oldValue: old, newValue: (words as string) || null, storageArea: localStorage, url: location.href }));
              },
              [HOME_KEY, a.words, a.live] as const,
            );
          case "pagehide":
            return page.evaluate(() => void window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
          case "pageshow":
            return page.evaluate((persisted) => void window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted })), a.persisted);
        }
      },
      observe: (page) => page.evaluate(() => (window as unknown as { __pd: { read0: () => Snap } }).__pd.read0()),
    }),
  },
  state: (): State => ({
    c: { a: { mounted: true, hidden: false, editing: false }, b: { mounted: true, hidden: false, editing: false }, c: { mounted: false, hidden: false, editing: false } },
    order: ["a", "b"],
    last: null,
    deliveries: [],
    uploads: { a: 0, b: 0, c: 0 },
    flushes: { a: 0, b: 0, c: 0 },
    armed: false,
    away: false,
    store: "",
    home: "",
    reads: 1,
    readN: 0,
    savedN: null,
    saveDue: false,
    did: [],
  }),
  choices(w): Choice<Act>[] {
    const s = w.state;
    const out: Choice<Act>[] = [];
    const ui = (a: UiA, weight = 1) => out.push(choice<Act>({ ui: a }, weight));
    if (s.away) {
      for (const words of WRITES) if (words !== s.store) ui({ kind: "write", words, live: false });
      ui({ kind: "pageshow", persisted: true }, 2);
      return out;
    }
    for (const id of IDS) {
      const c = s.c[id];
      ui({ kind: c.mounted ? "unmount" : "mount", id });
      if (!c.mounted) continue;
      ui({ kind: c.hidden ? "show" : "hide", id });
      ui({ kind: c.editing ? "unedit" : "edit", id });
      if (!c.hidden) ui({ kind: "use", id }, 2);
    }
    ui({ kind: "paste" }, 3);
    const to = target(s);
    if (to) for (const then of THENS) ui({ kind: "ghost", picture: true, then, to }, then === "none" ? 2 : 1);
    ui({ kind: "ghost", picture: false, then: "none", to });
    if (s.armed) out.push(choice<Act>(env.advance(100)));
    if (s.saveDue) out.push(choice<Act>(env.advance(1500)));
    ui({ kind: "read", n: s.readN + 1 });
    for (const words of WRITES) if (words !== s.store) ui({ kind: "write", words, live: true });
    ui({ kind: "pagehide" });
    ui({ kind: "pageshow", persisted: false });
    return out;
  },
  act(w, action) {
    const s = w.state;
    s.did = [];
    if (!("ui" in action)) {
      const ms = (action as { env: { by: { ms: number } } }).env.by.ms;
      if (ms >= 100) s.armed = false;
      if (ms >= 1500 && s.saveDue) {
        s.savedN = s.readN;
        s.saveDue = false;
      }
      w.env.advance(ms);
      return;
    }
    const a = action.ui;
    switch (a.kind) {
      case "mount":
        s.c[a.id].mounted = true;
        s.c[a.id].editing = false;
        s.order.push(a.id);
        s.did.push("remount");
        break;
      case "unmount":
        unmount(s, a.id);
        break;
      case "hide":
        s.c[a.id].hidden = true;
        break;
      case "show":
        s.c[a.id].hidden = false;
        break;
      case "edit":
        s.c[a.id].editing = true;
        break;
      case "unedit":
        s.c[a.id].editing = false;
        break;
      case "use":
        s.last = a.id;
        break;
      case "paste": {
        const to = target(s);
        if (target(s, true) !== to) s.did.push("hidden-skipped");
        if (to) {
          s.deliveries.push(`${to}:take`);
          s.uploads[to]++;
          s.did.push(to === s.last ? "paste-to-last-used" : "paste-to-newest");
        } else s.did.push("paste-nowhere");
        break;
      }
      case "ghost": {
        const to = target(s);
        if (target(s, true) !== to) s.did.push("hidden-skipped");
        if (!to) {
          s.did.push("ghost-nowhere");
          break;
        }
        if (!a.picture) {
          s.armed = true;
          s.did.push("ghost-armed");
          break;
        }
        s.armed = false;
        s.deliveries.push(`${to}:pending`);
        // The picture is still being made (a task after the paste) when `then` happens.
        if (a.then === "unmount") unmount(s, to);
        else if (a.then === "edit") s.c[to].editing = true;
        else if (a.then === "hide") s.c[to].hidden = true;
        if (a.then === "none" || a.then === "hide") s.uploads[to]++;
        s.did.push(`ghost-then-${a.then}`);
        break;
      }
      case "read":
        s.readN = a.n;
        s.saveDue = true;
        break;
      case "write":
        s.store = a.words;
        if (a.live) {
          s.home = a.words;
          s.reads++;
          s.did.push("storage-live");
        } else s.did.push("write-while-away");
        break;
      case "pagehide":
        for (const id of IDS) if (s.c[id].mounted) s.flushes[id]++;
        if (s.saveDue) {
          s.savedN = s.readN;
          s.saveDue = false;
          s.did.push("seen-kept-on-hide");
        }
        s.away = true;
        s.did.push("pagehide");
        break;
      case "pageshow":
        if (a.persisted) {
          if (s.home !== s.store) s.did.push("restored-stale-draft");
          s.home = s.store;
          s.reads++;
          s.away = false;
          s.did.push("bfcache-restore");
        } else s.did.push("first-pageshow");
        break;
    }
    w.hosts.ui.send(a);
  },
  check(w) {
    const s = w.state;
    const snap = w.snapshots["ui"] as Snap;
    assert(snap.ok, "mounted", "the slice is not on the page");
    const got = snap.deliveries.map((d) => `${d.to}:${d.how}`);
    assert(JSON.stringify(got) === JSON.stringify(s.deliveries), "stray-paste-target", `pastes went to ${JSON.stringify(got)}, expected ${JSON.stringify(s.deliveries)}`);
    for (const d of snap.deliveries) assert(d.connected && d.visible && d.ready, "stray-paste-target", `a paste went to ${d.to} while ${JSON.stringify(d)}`);
    for (const id of IDS) assert(snap.uploads[id] === s.uploads[id], "late-paste-dropped", `${id} uploaded ${snap.uploads[id]} files, ${s.uploads[id]} expected`);
    assert(snap.reads === s.reads, "bfcache-no-dup-listeners", `the drafts were read again ${snap.reads - 1} times, ${s.reads - 1} expected`);
    assert(snap.home === s.home, "bfcache-no-dup-listeners", `the Draft mark draws ${JSON.stringify(snap.home)}, expected ${JSON.stringify(s.home)} (stored ${JSON.stringify(s.store)})`);
    for (const id of IDS) assert(snap.flushes[id] === s.flushes[id], "bfcache-no-dup-listeners", `${id} flushed ${snap.flushes[id]} times, ${s.flushes[id]} expected`);
    if (s.savedN !== null) assert(snap.seen === s.savedN, "pagehide-kept", `the device keeps line ${snap.seen} of the thread, ${s.savedN} expected`);
    for (const d of s.did) w.collect(d);
    if (IDS.some((id) => s.c[id].mounted && s.c[id].hidden)) w.collect("a-composer-hidden");
  },
});

/** Runs in the page: the slice of the composer, with read-only hooks for `observe`. */
export function mount(root: HTMLElement, ctx: MountContext) {
  const hooks = {
    deliveries: [] as Delivery[],
    uploads: { a: 0, b: 0, c: 0 } as Record<Id, number>,
    flushes: { a: 0, b: 0, c: 0 } as Record<Id, number>,
    reads: 0,
  };
  const sig = (v: boolean) => createSignal(v, { ownedWrite: true });
  const state = {
    a: { mounted: sig(true), hidden: sig(false), editing: sig(false) },
    b: { mounted: sig(true), hidden: sig(false), editing: sig(false) },
    c: { mounted: sig(false), hidden: sig(false), editing: sig(false) },
  } as Record<Id, Record<"mounted" | "hidden" | "editing", ReturnType<typeof sig>>>;

  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const bytes = () => Uint8Array.from(atob(PNG), (ch) => ch.charCodeAt(0));
  const pageEl = () => document.getElementById("page")!;
  (window as unknown as { __pd: unknown }).__pd = {
    set(id: Id, k: "mounted" | "hidden" | "editing", v: boolean) {
      // A composer mounted again starts with no queued message in edit.
      if (k === "mounted" && v) state[id].editing[1](false);
      state[id][k][1](v);
    },
    paste() {
      // The focus off every field first (a press on the thread): the paste lands on the thread.
      (document.activeElement as HTMLElement | null)?.blur();
      const dt = new DataTransfer();
      dt.items.add(new File([bytes()], "shot.png", { type: "image/png" }));
      pageEl().dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    ghost(picture: boolean, then: Then, to: Id | null) {
      (document.activeElement as HTMLElement | null)?.blur();
      // WebKit's HDR screenshot: a paste whose types say `Files`, with no file, no item and no words.
      const dt = new DataTransfer();
      Object.defineProperty(dt, "types", { value: Object.freeze(["Files"]) });
      pageEl().dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      const trap = document.querySelector("[data-pill-paste-trap]");
      if (!picture || !trap) return;
      // In the same turn, WebKit hands the trap the picture as markup on its `beforeinput`.
      const pic = new DataTransfer();
      pic.setData("text/html", `<img src="data:image/png;base64,${PNG}">`);
      trap.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertFromPaste", dataTransfer: pic, bubbles: true, cancelable: true }));
      // While the picture is still being made (a task from now): its composer goes, or edits a queued message, or hides.
      if (!to || then === "none") return;
      if (then === "unmount") state[to].mounted[1](false);
      else if (then === "edit") state[to].editing[1](true);
      else state[to].hidden[1](true);
    },
    read(thread: string, n: number) {
      readThread(thread, { last_at: n, "last_turn.at": n } as unknown as Row);
    },
    read0(): Snap {
      let seen: number | null = null;
      try {
        seen = (JSON.parse(localStorage.getItem(SEEN_KEY) ?? "null") as { at?: Record<string, { line: number }> } | null)?.at?.[THREAD]?.line ?? null;
      } catch {
        seen = null;
      }
      return {
        ok: !!document.getElementById("page"),
        deliveries: hooks.deliveries.map((d) => ({ ...d })),
        uploads: { ...hooks.uploads },
        flushes: { ...hooks.flushes },
        reads: hooks.reads,
        home: document.getElementById("home-draft")?.textContent ?? "",
        seen,
      };
    },
  };

  function Box(props: { id: Id }) {
    const id = props.id;
    const editing = state[id].editing[0];
    const key = `thr_${id}`;
    let field: EditorApi | undefined;
    let box: HTMLFormElement | undefined;
    let lastKept = untrack(() => draftOf(key));
    const taker: PasteTaker = {
      box: () => box,
      ready: () => !editing() && !!field,
      take: (files) => {
        record("take");
        for (const f of files) field?.upload(f);
      },
      takePending: (files) => {
        record("pending");
        for (const f of files) field?.uploadPending(f);
      },
    };
    const record = (how: Delivery["how"]) => {
      const b = box;
      hooks.deliveries.push({
        to: id,
        how,
        connected: !!b?.isConnected,
        visible: !!b && b.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true } as CheckVisibilityOptions),
        ready: taker.ready(),
      });
    };
    onCleanup(takeStrayPastes(taker));
    // As the composer keeps its draft once more as the page is hidden or left: only words changed here are written.
    const flush = () => {
      hooks.flushes[id]++;
      if (!field || editing()) return;
      const words = field.value;
      if (words !== lastKept) {
        keepDraft(key, words);
        lastKept = words;
      }
    };
    window.addEventListener("pagehide", flush);
    onCleanup(() => window.removeEventListener("pagehide", flush));
    // Used last (a press, the focus): a paste outside every field comes to this one.
    const used = () => usedLast(taker);
    let unbox: (() => void) | undefined;
    onCleanup(() => unbox?.());
    return (
      <form
        id={`box-${id}`}
        class="comp"
        ref={(el: HTMLFormElement) => {
          box = el;
          unbox?.();
          el.addEventListener("pointerdown", used, true);
          el.addEventListener("focusin", used, true);
          unbox = () => {
            el.removeEventListener("pointerdown", used, true);
            el.removeEventListener("focusin", used, true);
          };
        }}
      >
        <RichEditor
          id={`msg-${id}`}
          label={`Message ${id}`}
          placeholder={`Message ${id}`}
          kept={!editing()}
          chips={!editing()}
          initial={untrack(() => draftOf(key))}
          onChange={(words) => {
            if (editing()) return;
            keepDraft(key, words);
            lastKept = words;
          }}
          onSubmit={() => {}}
          onError={() => hooks.uploads[id]++}
          api={(a) => (field = a)}
        />
      </form>
    );
  }

  // The sidebar's Draft mark for a new thread at Home: read in a tracked scope, so another tab's draft is drawn.
  function DraftMark() {
    createEffect(
      () => draftOf("new:home"),
      () => {
        hooks.reads++;
      },
    );
    return <span id="home-draft">{draftOf(newDraftKey(null))}</span>;
  }

  const style = document.createElement("style");
  // How a composer pane is hidden: `display: none`; the planted bug keeps it laid out, only invisible.
  style.textContent = `${ctx.bug === BUG ? ".off{visibility:hidden}" : ".off{display:none}"} .pane{width:600px;margin:4px 0} .comp{border:1px solid #ccc;padding:4px;min-height:32px} #page{height:80px;background:#f4f4f4}`;
  document.head.appendChild(style);
  render(
    () => (
      <div style={{ font: "16px/1.4 sans-serif", padding: "8px" }}>
        <div id="page">
          The thread. <DraftMark />
        </div>
        {IDS.map((id) => (
          <div class={state[id].hidden[0]() ? "pane off" : "pane"} id={`pane-${id}`}>
            <Show when={state[id].mounted[0]()}>
              <Box id={id} />
            </Show>
          </div>
        ))}
      </div>
    ),
    root,
  );
}
