// A real-DOM model test (anomalyco/tear, `*.tear.tsx`, @anomaly/tear-browser) of the composer's field
// (`src/thread/RichEditor.tsx`, on `@ui-sdk/solid/token-input`'s contenteditable) under IME composition in headless
// Chromium: real `compositionstart` / `compositionupdate` / `compositionend` from the browser's own IME pipeline (CDP
// `Input.imeSetComposition`, committed with `Input.insertText`), real caret and selection keys, real typing, and the
// field's own reactive updates racing it: a pasted picture still decoding (`EditorApi.uploadPending`, the loading chip
// a WebKit HDR screenshot stands as, `strayPaste.ts` / `onPasteFiles`) settling with no file while a word is being
// composed, and words put in from outside (`EditorApi.load`, a draft given back) between compositions.
//
// Mounted alone: `RichEditor` is the real component with its real props; nothing in it is stood in. The sync engine is
// never started (`the()` would throw), which no path driven here reaches: a pending chip only ever settles with no file.
//
// What it found in the real field (TEAR-W13, fixed in `RichEditor.tsx`, pinned in tear.pins.json): a loading chip's
// answer redrew the words under an active composition and wiped it (now held until the composition ends,
// `afterComposing`); a chip that came to nothing left the caret a place past the member's, one place per chip
// (`settles`); and a composition taken back to nothing in an empty field left Chromium's placeholder `<br>`, read as a
// new line (`dropPlaceholder`). Not held here, as Chromium's and not the field's: where Home and End stop among chips,
// and Shift+Arrow selecting only the editor's zero-width anchor beside a chip (no IME composition is started there).
//
// What it holds the code to:
//   - composition-not-clobbered: while a word is being composed, the field shows the composition as the IME last set
//     it, and the browser started and ended exactly the compositions the member made (none cancelled under them).
//   - commit-order: between compositions the field draws exactly the words and chips put in, in order, at the caret
//     they were put at; and the draft the composer keeps (`onChange`) is the field's value (unless words were `load`ed).
//   - selection-valid: the caret is in the field, within its words, where the last action left it (a chip settling
//     before the caret keeps the caret between the same characters), and during a composition at its end; caret keys
//     move it the way they say.
//   - no-duplicate-commit: a committed word is never drawn more times than it was committed, and no composition ends
//     twice.
//
// Planted bug (`--plant-bug`): `compositionend-reinsert`, a keyboard hook that puts `compositionend`'s data in once more,
// as if the engine had not (WebKit's order, where `compositionend` comes before the last `input`), so Chromium's
// committed word lands twice.
//
//   bash pill/scripts/tear-browser.sh test test/composer-ime-selection.tear.tsx --runs 40
//   bash pill/scripts/tear-browser.sh test test/composer-ime-selection.tear.tsx --plant-bug

import { assert, choice, test, type Choice } from "@anomaly/tear/mbt";
import { browser, type MountContext } from "@anomaly/tear-browser";
import { render } from "@solidjs/web";
import { RichEditor, type EditorApi } from "../src/thread/RichEditor";

const BUG = "compositionend-reinsert";

/** The words an IME composes: what is typed (each step of the reading) and what it is committed as. */
const WORDS = [
  { reading: ["か", "かん", "かんじ"], word: "漢字" },
  { reading: ["に", "にほ", "にほん"], word: "日本" },
  { reading: ["あ", "あめ"], word: "雨" },
] as const;
const TYPED = ["ab", " ", "x"] as const;
const LOADS = ["", "draft one", "ab"] as const;
const KEYS = ["ArrowLeft", "ArrowRight", "Home", "End", "Shift+ArrowLeft"] as const;
type Key = (typeof KEYS)[number];

type A =
  | { kind: "focus" }
  | { kind: "type"; text: string }
  | { kind: "key"; key: Key }
  | { kind: "compose"; text: string }
  | { kind: "commit"; text: string }
  | { kind: "pend" }
  | { kind: "settle"; n: number }
  | { kind: "load"; text: string };

interface Snap {
  ok: boolean;
  /** The field as drawn: its words, a chip one U+FFFC, the editor's zero-width anchors left out. */
  dom: string;
  sel: [number, number] | null;
  focused: boolean;
  starts: number;
  ends: number;
  /** The words the composer was last told (`onChange`), and how many times. */
  last: string | null;
  changes: number;
  value: string;
  errors: string[];
}

const CHIP = "\uFFFC";
/** A pending chip in the model's cells. */
const chipCell = (n: number) => `#${n}`;
const isChipCell = (c: string) => c.startsWith("#");

interface State {
  focused: boolean;
  /** The field's committed contents, one cell a character or a chip (`#n`). */
  cells: string[];
  sel: [number, number];
  /** The page's selection holds only the editor's zero-width anchor beside a chip (Shift+Arrow over it): no place by
   *  the editor's count, but not a caret either. */
  anchorOnly: boolean;
  /** The composition under way: where it stands, which word, how far through its reading. */
  comp: { at: number; w: number; r: number } | null;
  starts: number;
  ends: number;
  /** Pending chips made so far, and those not yet settled. */
  made: number;
  open: number[];
  /** Chips settled while a word was being composed: their answer waits for the composition to end. */
  deferred: number[];
  /** Whether the composer's draft is the field's value (false after a `load`, which is not typing). */
  synced: boolean;
  /** Committed words, by how many times each was committed. */
  committed: Record<string, number>;
  /** What the last step did, for coverage. */
  did: string[];
}

const drawn = (cells: readonly string[]) => cells.map((c) => (isChipCell(c) ? CHIP : c)).join("");
const serialized = (cells: readonly string[]) => cells.filter((c) => !isChipCell(c)).join("");
const chars = (s: string) => Array.from(s);
const count = (hay: string, needle: string) => (needle ? hay.split(needle).length - 1 : 0);

/** A settled chip taken out of the field: the member's caret stays between the same characters. */
function unchip(s: State, n: number): void {
  const i = s.cells.indexOf(chipCell(n));
  if (i < 0) return;
  s.cells.splice(i, 1);
  s.anchorOnly = false;
  s.did.push(i < s.sel[0] ? "settle-before-caret" : "settle-after-caret");
  s.sel = [s.sel[0] > i ? s.sel[0] - 1 : s.sel[0], s.sel[1] > i ? s.sel[1] - 1 : s.sel[1]];
  s.synced = true;
}

const sessions = new WeakMap<object, Promise<{ send: (m: string, p?: Record<string, unknown>) => Promise<unknown> }>>();

export default test<{ ui: A }, State>({
  id: "composer-ime-selection",
  bug: BUG,
  maxSteps: 10,
  // Floors from seeds 1..12 at --runs 40 (floor(min - 300*sqrt(p(1-p)/40))). Collected but not required, their minimum
  // holding no floor above 0: settle-mid-composition (min 10%), settle-before-caret, selection-range (15%),
  // typed-over-selection, settle-after-caret; the pinned tokens hold the first two's bugs.
  cover: {
    "compose-start": 68,
    composing: 68,
    key: 48,
    commit: 39,
    "chip-in-field": 31,
    pend: 31,
    typed: 21,
    "compose-update": 21,
    load: 19,
    "compose-cancel": 1,
    "compose-beside-chip": 1,
  },
  hosts: {
    ui: browser<void, A, Snap>({
      build: { vite: { excludePlugins: ["pill-build-stamp", "pill-whats-new-feeds", "pill-brotli-assets"] } },
      viewport: { width: 640, height: 240 },
      act: async (page, a) => {
        const cdp = () => {
          let s = sessions.get(page);
          if (!s) sessions.set(page, (s = page.context().newCDPSession(page) as never));
          return s!;
        };
        switch (a.kind) {
          case "focus":
            await page.evaluate(() => (window as unknown as { __ime: { api: EditorApi } }).__ime.api.focus());
            return null;
          case "type":
            await page.keyboard.insertText(a.text);
            return null;
          case "key":
            await page.keyboard.press(a.key);
            return page.evaluate(() => ({ sel: (window as unknown as { __ime: { read: () => Snap } }).__ime.read().sel, collapsed: getSelection()?.isCollapsed ?? true }));
          case "compose":
            // The IME's composition text, the caret at its end; an empty one cancels it.
            await (await cdp()).send("Input.imeSetComposition", { text: a.text, selectionStart: a.text.length, selectionEnd: a.text.length });
            return null;
          case "commit":
            await (await cdp()).send("Input.insertText", { text: a.text });
            return null;
          case "pend":
            await page.evaluate(() => (window as unknown as { __ime: { pend: () => void } }).__ime.pend());
            return null;
          case "settle":
            await page.evaluate((n) => (window as unknown as { __ime: { settle: (n: number) => void } }).__ime.settle(n), a.n);
            return null;
          case "load":
            await page.evaluate((t) => (window as unknown as { __ime: { api: EditorApi } }).__ime.api.load(t), a.text);
            return null;
        }
      },
      observe: (page) => page.evaluate(() => (window as unknown as { __ime: { read: () => Snap } }).__ime.read()),
    }),
  },
  state: (): State => ({ focused: false, cells: [], sel: [0, 0], anchorOnly: false, comp: null, starts: 0, ends: 0, made: 0, open: [], deferred: [], synced: true, committed: {}, did: [] }),
  choices(w): Choice<{ ui: A }>[] {
    const s = w.state;
    const out: Choice<{ ui: A }>[] = [];
    const ui = (a: A, weight = 1) => out.push(choice({ ui: a }, weight));
    if (!s.focused) {
      ui({ kind: "focus" });
      return out;
    }
    for (const n of s.open) ui({ kind: "settle", n }, s.comp ? 6 : 2);
    if (s.comp) {
      const word = WORDS[s.comp.w]!;
      if (s.comp.r + 1 < word.reading.length) ui({ kind: "compose", text: word.reading[s.comp.r + 1]! }, 3);
      ui({ kind: "commit", text: word.word }, 3);
      ui({ kind: "compose", text: "" });
      return out;
    }
    for (const text of TYPED) ui({ kind: "type", text });
    for (const key of KEYS) ui({ kind: "key", key }, key === "Shift+ArrowLeft" ? 2 : 1);
    // An IME composition starts at a caret (over the editor's own zero-width anchor, Chromium's composition is not
    // the field's to keep: an empty one then cancels nothing).
    if (s.sel[0] === s.sel[1] && !s.anchorOnly) WORDS.forEach((word) => ui({ kind: "compose", text: word.reading[0] }, 2));
    if (s.made < 3) ui({ kind: "pend" }, 3);
    for (const text of LOADS) ui({ kind: "load", text });
    return out;
  },
  act(w, action) {
    const a = action.ui;
    const s = w.state;
    s.did = [];
    // Anything that puts words or a chip in (or the caret at the end) leaves a caret; a key is read back (`reply`).
    if (a.kind === "type" || a.kind === "pend" || a.kind === "focus" || a.kind === "key" || (a.kind === "load" && a.text !== serialized(s.cells))) s.anchorOnly = false;
    const at = (n: number) => Math.max(0, Math.min(n, s.cells.length));
    switch (a.kind) {
      case "focus":
        s.focused = true;
        s.sel = [s.cells.length, s.cells.length];
        break;
      case "type": {
        const [b, e] = s.sel;
        s.cells.splice(b, e - b, ...chars(a.text));
        s.sel = [b + chars(a.text).length, b + chars(a.text).length];
        s.synced = true;
        s.did.push(e > b ? "typed-over-selection" : "typed");
        break;
      }
      case "key":
        // Where the caret goes is read back (`reply`): the editor's anchors around chips are the browser's to step over.
        s.did.push("key");
        break;
      case "compose": {
        if (!s.comp) {
          const wi = WORDS.findIndex((x) => x.reading[0] === a.text);
          s.comp = { at: s.sel[0], w: wi, r: 0 };
          s.starts++;
          s.did.push("compose-start");
          if (s.cells.some(isChipCell)) s.did.push("compose-beside-chip");
        } else if (a.text === "") {
          s.sel = [s.comp.at, s.comp.at];
          s.comp = null;
          s.ends++;
          s.did.push("compose-cancel");
          for (const n of s.deferred.splice(0)) unchip(s, n);
        } else {
          s.comp.r++;
          s.did.push("compose-update");
        }
        break;
      }
      case "commit": {
        const c = s.comp!;
        s.cells.splice(c.at, 0, ...chars(a.text));
        s.sel = [c.at + chars(a.text).length, c.at + chars(a.text).length];
        s.committed[a.text] = (s.committed[a.text] ?? 0) + 1;
        s.comp = null;
        s.ends++;
        s.synced = true;
        s.did.push("commit");
        for (const n of s.deferred.splice(0)) unchip(s, n);
        break;
      }
      case "pend": {
        const n = s.made++;
        const [b, e] = s.sel;
        // A chip put in at the caret is spaced from what follows it (`@ui-sdk` `insertAt`), the caret after both.
        const following = s.cells[e];
        const cells = [chipCell(n), ...(following === undefined || !/\s/.test(isChipCell(following) ? "x" : following) ? [" "] : [])];
        s.cells.splice(b, e - b, ...cells);
        s.sel = [b + cells.length, b + cells.length];
        s.open.push(n);
        s.synced = true;
        s.did.push("pend");
        break;
      }
      case "settle": {
        s.open = s.open.filter((n) => n !== a.n);
        // While a word is being composed, the chip's answer waits for it (a redraw would wipe the composition).
        if (s.comp) {
          s.deferred.push(a.n);
          s.did.push("settle-mid-composition");
        } else unchip(s, a.n);
        break;
      }
      case "load":
        // The same words as the field's are no change: nothing is put in, the caret stays.
        if (a.text !== serialized(s.cells)) {
          s.cells = chars(a.text);
          s.sel = [at(s.cells.length), at(s.cells.length)];
          s.synced = false;
          s.did.push("load");
        }
        break;
    }
    w.hosts.ui.send(a);
  },
  reply(w, sent, reply) {
    const a = sent.action as A;
    if (a.kind !== "key") return;
    const s = w.state;
    const { sel: got, collapsed } = reply as { sel: [number, number] | null; collapsed: boolean };
    assert(!!got, "selection-valid", `no caret in the field after ${a.key}`);
    const [b, e] = s.sel;
    const len = s.cells.length;
    const [gb, ge] = got!;
    assert(gb >= 0 && gb <= ge && ge <= len, "selection-valid", `${a.key} left the selection at [${gb},${ge}] in ${len} places`);
    if (a.key === "ArrowLeft") assert(ge === gb && gb <= (b === e ? b : b), "selection-valid", `ArrowLeft from [${b},${e}] went to [${gb},${ge}]`);
    if (a.key === "ArrowRight") assert(ge === gb && gb >= e, "selection-valid", `ArrowRight from [${b},${e}] went to [${gb},${ge}]`);
    // Home and End go no further than the line's ends; where among a row of chips they stop is Chromium's (it stops at a
    // chip's edge), not the field's.
    if (a.key === "Home") assert(ge === gb && gb <= b, "selection-valid", `Home from [${b},${e}] went to [${gb},${ge}]`);
    if (a.key === "End") assert(ge === gb && gb >= e, "selection-valid", `End from [${b},${e}] went to [${gb},${ge}] of ${len}`);
    if (a.key === "Shift+ArrowLeft") assert(gb <= b && ge <= Math.max(b, e), "selection-valid", `Shift+ArrowLeft from [${b},${e}] went to [${gb},${ge}]`);
    s.sel = [gb, ge];
    s.anchorOnly = gb === ge && !collapsed;
  },
  check(w) {
    const s = w.state;
    const snap = w.snapshots["ui"] as Snap;
    assert(snap.ok, "mounted", "the field is not on the page");
    if (w.step === 0) return;
    const want = drawn(s.cells);
    // No duplicate commit: a word never drawn more than it was committed (or typed over since), no composition ended twice.
    for (const [word] of Object.entries(s.committed)) {
      const can = count(want, word);
      const has = count(snap.dom, word);
      assert(has <= can, "no-duplicate-commit", `"${word}" drawn ${has} times, ${can} expected: ${JSON.stringify(snap.dom)}`);
    }
    assert(snap.ends <= s.ends, "no-duplicate-commit", `${snap.ends} compositions ended, ${s.ends} made`);
    if (s.comp) {
      const reading = WORDS[s.comp.w]!.reading[s.comp.r]!;
      const shown = want.slice(0, s.comp.at) + reading + want.slice(s.comp.at);
      assert(snap.starts === s.starts && snap.ends === s.ends, "composition-not-clobbered", `compositions started ${snap.starts}/${s.starts}, ended ${snap.ends}/${s.ends}`);
      assert(snap.dom === shown, "composition-not-clobbered", `composing "${reading}": drawn ${JSON.stringify(snap.dom)}, expected ${JSON.stringify(shown)}`);
      const end = s.comp.at + chars(reading).length;
      if (s.focused) assert(!!snap.sel && snap.sel[0] === end && snap.sel[1] === end, "selection-valid", `composing: caret at ${JSON.stringify(snap.sel)}, expected ${end}`);
    } else {
      assert(snap.starts === s.starts && snap.ends === s.ends, "composition-not-clobbered", `compositions started ${snap.starts}/${s.starts}, ended ${snap.ends}/${s.ends}`);
      assert(snap.dom === want, "commit-order", `drawn ${JSON.stringify(snap.dom)}, expected ${JSON.stringify(want)}`);
      if (s.synced && snap.changes > 0) assert(snap.last === snap.value, "commit-order", `draft ${JSON.stringify(snap.last)} is not the field's ${JSON.stringify(snap.value)}`);
      if (s.focused) {
        assert(snap.focused, "selection-valid", "the field lost the focus");
        assert(!!snap.sel && snap.sel[0] === s.sel[0] && snap.sel[1] === s.sel[1], "selection-valid", `caret ${JSON.stringify(snap.sel)}, expected ${JSON.stringify(s.sel)} in ${JSON.stringify(want)}`);
      }
    }
    assert(snap.errors.length === 0, "no-errors", snap.errors.join("; "));
    for (const d of s.did) w.collect(d);
    if (s.comp) w.collect("composing");
    if (s.sel[0] !== s.sel[1]) w.collect("selection-range");
    if (s.cells.some(isChipCell)) w.collect("chip-in-field");
  },
});

/** Runs in the page: the real field, alone, with read-only hooks for `observe`. */
export function mount(root: HTMLElement, ctx: MountContext) {
  const hooks = {
    api: undefined as EditorApi | undefined,
    last: null as string | null,
    changes: 0,
    errors: [] as string[],
    starts: 0,
    ends: 0,
    settles: [] as Array<(f: File | null) => void>,
    pend() {
      hooks.api!.uploadPending(new Promise<File | null>((res) => hooks.settles.push(res)));
    },
    settle(n: number) {
      hooks.settles[n]?.(null);
    },
    read(): Snap {
      const el = document.getElementById("msg");
      if (!el) return { ok: false, dom: "", sel: null, focused: false, starts: 0, ends: 0, last: null, changes: 0, value: "", errors: [] };
      const isHost = (n: Node): n is Element => n.nodeType === 1 && ((n as Element).hasAttribute("data-token-id") || (n as Element).getAttribute("contenteditable") === "false");
      const lengthOf = (n: Node): number => {
        if (n.nodeType === 3) return (n as Text).data.replace(/\u200B/g, "").length;
        if (isHost(n)) return 1;
        if (n.nodeName === "BR") return (n as Element).hasAttribute("data-ui-sentinel") ? 0 : 1;
        let t = 0;
        n.childNodes.forEach((c) => (t += lengthOf(c)));
        return t;
      };
      const text = (n: Node): string => {
        let out = "";
        n.childNodes.forEach((c) => {
          if (c.nodeType === 3) out += (c as Text).data.replace(/\u200B/g, "");
          else if (isHost(c)) out += CHIP;
          else if (c.nodeName === "BR") out += (c as Element).hasAttribute("data-ui-sentinel") ? "" : "\n";
          else out += text(c);
        });
        return out;
      };
      const offsetOf = (node: Node, offset: number): number => {
        const inEl = node.nodeType === 1 ? (node as Element) : node.parentElement;
        const host = inEl?.closest("[data-token-id]");
        if (host && el.contains(host) && host !== el) {
          node = host.parentNode!;
          offset = Array.prototype.indexOf.call(node.childNodes, host);
        }
        let total = 0;
        if (node.nodeType === 3) total = (node as Text).data.slice(0, offset).replace(/\u200B/g, "").length;
        else for (let i = 0; i < offset && i < node.childNodes.length; i++) total += lengthOf(node.childNodes[i]!);
        for (let cur: Node | null = node; cur && cur !== el; cur = cur.parentNode) for (let sib = cur.previousSibling; sib; sib = sib.previousSibling) total += lengthOf(sib);
        return total;
      };
      const s = getSelection();
      let sel: [number, number] | null = null;
      if (s && s.rangeCount && el.contains(s.anchorNode)) {
        const r = s.getRangeAt(0);
        const a = offsetOf(r.startContainer, r.startOffset);
        const b = offsetOf(r.endContainer, r.endOffset);
        sel = [Math.min(a, b), Math.max(a, b)];
      }
      return {
        ok: true,
        dom: text(el),
        sel,
        focused: document.activeElement === el,
        starts: hooks.starts,
        ends: hooks.ends,
        last: hooks.last,
        changes: hooks.changes,
        value: hooks.api?.value ?? "",
        errors: [...hooks.errors],
      };
    },
  };
  (window as unknown as { __ime: typeof hooks }).__ime = hooks;
  // Counted as the page sees them, before the editor's own listeners.
  document.addEventListener("compositionstart", () => hooks.starts++, true);
  document.addEventListener("compositionend", () => hooks.ends++, true);
  if (ctx.bug === BUG) {
    // The planted bug: the committed word put in again after the engine (and the editor) already took it.
    document.addEventListener("compositionend", (e) => {
      if (e.data) hooks.api?.insertText(e.data);
    });
  }
  render(
    () => (
      <div style={{ padding: "12px", width: "560px", font: "16px/1.4 sans-serif" }}>
        <RichEditor
          id="msg"
          label="Message"
          placeholder="Message"
          kept={true}
          initial=""
          onChange={(words) => {
            hooks.last = words;
            hooks.changes++;
          }}
          onSubmit={() => {}}
          onError={(why) => hooks.errors.push(why)}
          api={(a) => (hooks.api = a)}
        />
      </div>
    ),
    root,
  );
}
