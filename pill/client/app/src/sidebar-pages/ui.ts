// `window.pill.ui`: the kit's few helpers that need a script. Numbers with a true minus; a virtual table for a long
// ledger (rows of one height, drawn only near the screen, columns by priority); a Kanban board's wiring (drag between
// columns on a desk, one column at a time on a phone, switched by a `.u-seg`; and, for keys, touch and assistive tech,
// `Move to…` on any card: a `[data-kanban-move]` control in it asks the app's own picker, `pill.select`, where to).
//
// `makeUi` runs inside the Page's frame (serialized into its bootstrap), so it names nothing outside itself.

export interface Column {
  key: string;
  label: string;
  /** 1 always shows; 2 hides under 720px of table; 3 under 960px. A phone frame shows only 1. */
  prio?: 1 | 2 | 3;
  num?: boolean;
  /** A grid track (`minmax(0, 2fr)`, `96px`). */
  width?: string;
  decimals?: number;
}

export interface VirtualOpts {
  columns: Column[];
  rows: Record<string, unknown>[];
  /** What a cell shows; a string is set as text, never as markup. */
  render?: (row: Record<string, unknown>, col: Column) => string | Node;
  onRow?: (row: Record<string, unknown>, index: number) => void;
  overscan?: number;
  label?: string;
}

export interface VirtualHandle {
  update(rows: Record<string, unknown>[]): void;
  scrollTo(index: number): void;
  /** The rows drawn now, as `[start, end)`. */
  range(): [number, number];
  destroy(): void;
}

export interface KanbanOpts {
  /**
   * A card moved: its `data-id`, the column's `data-col` it went to, and the card it now sits before (or null: the
   * end of the column). Dragging and `Move to…` both say it this way.
   */
  onMove?: (card: string, to: string, before: string | null) => void;
}

export interface KanbanHandle {
  /** Shows one column (a phone shows one at a time). */
  show(col: string): void;
  /**
   * `Move to…` for a card: the app's picker offers every other column; the one chosen is told to `onMove` (the card
   * goes to that column's end). Answers the column chosen, or null when nothing was.
   */
  moveTo(card: string): Promise<string | null>;
  destroy(): void;
}

// Kit 2 (wiki `architecture/built-in-views-foundations-spec` §3): layout and interactive helpers, each
// `pill.ui.<name>(element, options)` answering `{ update, focus, destroy }`. Words are always set as text, never as
// markup; every control is labelled; nothing is drag-only.

/** The handle every Kit 2 helper answers. */
export interface Kit2Handle<O> {
  /** Draws it again with these options over the ones it has. */
  update(opts: Partial<O>): void;
  focus(): void;
  destroy(): void;
}

export interface FilterTab {
  id: string;
  label: string;
  count?: number;
}

export interface FilterBarOpts {
  /** What the search box and the tabs are called, for assistive tech. */
  label: string;
  placeholder?: string;
  query?: string;
  tabs?: FilterTab[];
  /** The tab chosen; the first when left out. */
  active?: string | null;
  /** The live result count, as words (`13 clusters`). */
  count?: string;
  /** A key that puts the search box in focus from anywhere in the View (`/`), shown in the box on a desk. */
  shortcut?: string;
  onChange?: (state: { query: string; tab: string | null }) => void;
}

export interface DataGridOpts {
  columns: (Column & { sub?: string })[];
  rows: Record<string, unknown>[];
  /** Which field keys a row (`id` when left out). */
  key?: string;
  selected?: string | null;
  label: string;
  render?: (row: Record<string, unknown>, col: Column) => string | Node;
  onSelect?: (row: Record<string, unknown>) => void;
  /** What an empty grid says. */
  empty?: string;
}

export interface SplitPaneOpts {
  label: string;
  /** The list pane's share of the width, in percent (40 when left out). */
  size?: number;
  min?: number;
  max?: number;
  /**
   * The detail pane's own width in px instead (an inspector): the list takes the rest, and `min`/`max` and the
   * separator's value are the detail's px (320 to 560 when left out).
   */
  detail?: number;
  /** On a desk, the split fills the frame down to its foot and each pane scrolls on its own. */
  fill?: boolean;
  /**
   * Under this many px of its own width the split shows one pane at a time, as on a phone (a tablet beside the app's
   * sidebar): marked `data-stack`. A phone frame always does.
   */
  stack?: number;
  /** What a phone shows: the list or the detail. */
  show?: "list" | "detail";
  back?: string;
  /** The kit's own Back on a phone (true when left out); false when the detail draws its own bar. */
  backButton?: boolean;
  onBack?: () => void;
}

export interface DiffSide {
  label: string;
  text: string;
}

export interface DiffViewerOpts {
  label: string;
  before: DiffSide;
  after: DiffSide;
}

export interface TimelineEvent {
  id: string;
  at: string;
  title: string;
  detail?: string;
}

export interface TimelineOpts {
  label: string;
  events: TimelineEvent[];
}

export interface Ui {
  num(v: number | null | undefined, opts?: { decimals?: number; unit?: string; sign?: boolean }): string;
  windowOf(scrollTop: number, viewH: number, rowH: number, count: number, overscan?: number): { start: number; end: number; top: number; total: number };
  shownColumns(cols: Column[], width: number, phone: boolean): Column[];
  virtualTable(el: Element, opts: VirtualOpts): VirtualHandle;
  kanban(root: Element, opts?: KanbanOpts): KanbanHandle;
  filterBar(el: Element, opts: FilterBarOpts): Kit2Handle<FilterBarOpts>;
  dataGrid(el: Element, opts: DataGridOpts): Kit2Handle<DataGridOpts>;
  splitPane(el: Element, opts: SplitPaneOpts): Kit2Handle<SplitPaneOpts> & { show(which: "list" | "detail"): void };
  diffViewer(el: Element, opts: DiffViewerOpts): Kit2Handle<DiffViewerOpts> & { changes(): number };
  timeline(el: Element, opts: TimelineOpts): Kit2Handle<TimelineOpts>;
  /** Kit 3's, named here and in both linters before they are drawn: each throws `pill.ui: not in this build`. */
  groupedList(...args: unknown[]): never;
  tabs(...args: unknown[]): never;
  splitButton(...args: unknown[]): never;
  checksLedger(...args: unknown[]): never;
  agentActivity(...args: unknown[]): never;
  patchViewer(...args: unknown[]): never;
  ago(...args: unknown[]): never;
}

/** What the kit says itself, where a Page gives no words of its own. */
export interface UiWords {
  moveTo: string;
  clear: string;
  search: string;
  /** Each with the Page's own `label` in it. */
  searchIn: string;
  resize: string;
  empty: string;
  back: string;
  removed: string;
  added: string;
}

/** `words`: the app's own, in its language (`frameWords.ts`); any left out is said in English. */
export function makeUi(words?: Partial<UiWords> | null): Ui {
  const MINUS = "−";
  const W: UiWords = { moveTo: "Move to", clear: "Clear", search: "Search", searchIn: "Search {label}", resize: "Resize {label}", empty: "Nothing here", back: "Back to list", removed: "Removed", added: "Added", ...words };
  // A Page's label in the kit's words, a space where Chinese meets a Latin letter or a digit (as `i18n/spacing.ts` sets
  // it): `搜索 Orders`, `搜索订单`.
  const meets = (a: string, b: string) => {
    const x = Array.from(a).pop() ?? "";
    const y = Array.from(b)[0] ?? "";
    const han = /\p{Script=Han}/u;
    const latin = /[\p{Script=Latin}\p{Nd}]/u;
    return (han.test(x) && latin.test(y)) || (latin.test(x) && han.test(y)) ? `${a} ${b}` : a + b;
  };
  const named = (said: string, label: string) => said.split("{label}").reduce((a, b) => meets(meets(a, label), b));
  const fail = (why: string): never => {
    throw new Error(`pill.ui: ${why}`);
  };

  const num = (v: number | null | undefined, opts: { decimals?: number; unit?: string; sign?: boolean } = {}): string => {
    if (v === null || v === undefined || !Number.isFinite(v)) return "–";
    const d = typeof opts.decimals === "number" ? Math.max(0, Math.min(6, Math.floor(opts.decimals))) : Number.isInteger(v) ? 0 : 2;
    const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
    const zero = s.replace(/[0.,]/g, "") === "";
    const lead = v < 0 && !zero ? MINUS : opts.sign && v > 0 && !zero ? "+" : "";
    return lead + s + (opts.unit ?? "");
  };

  const windowOf = (scrollTop: number, viewH: number, rowH: number, count: number, overscan = 8) => {
    const h = Math.max(1, rowH);
    const total = Math.max(0, count) * h;
    const first = Math.floor(Math.max(0, scrollTop) / h);
    const last = Math.ceil((Math.max(0, scrollTop) + Math.max(0, viewH)) / h);
    const start = Math.max(0, Math.min(count, first - overscan));
    const end = Math.max(start, Math.min(count, last + overscan));
    return { start, end, top: start * h, total };
  };

  const shownColumns = (cols: Column[], width: number, phone: boolean) =>
    cols.filter((c) => {
      const p = c.prio ?? 1;
      if (phone) return p <= 1;
      if (width <= 720) return p <= 1;
      if (width <= 960) return p <= 2;
      return true;
    });

  const virtualTable = (el: Element, opts: VirtualOpts): VirtualHandle => {
    if (!el || !opts || !Array.isArray(opts.columns) || !opts.columns.length) fail("virtualTable(element, { columns, rows })");
    const host = el as HTMLElement;
    const doc = host.ownerDocument;
    const win = doc.defaultView as Window & typeof globalThis;
    let rows = Array.isArray(opts.rows) ? opts.rows : [];
    let drawn: [number, number] = [0, 0];
    let drawnH = 0;
    /** The row `scrollTo` is on its way to, for as long as nobody else has moved the page. */
    let goal: number | null = null;
    let cols: Column[] = [];
    host.classList.add("u-vt");
    host.setAttribute("role", "table");
    if (opts.label) host.setAttribute("aria-label", opts.label);
    host.textContent = "";
    const head = doc.createElement("div");
    head.className = "u-vt-head";
    head.setAttribute("role", "row");
    const body = doc.createElement("div");
    body.className = "u-vt-body";
    body.setAttribute("role", "rowgroup");
    host.append(head, body);
    const rowH = () => {
      const v = parseFloat(win.getComputedStyle(host).getPropertyValue("--u-row"));
      return Number.isFinite(v) && v > 0 ? v : 36;
    };
    const phone = () => doc.documentElement.getAttribute("data-frame") === "phone";
    const track = () => cols.map((c) => c.width ?? (c.num ? "minmax(64px, auto)" : "minmax(0, 1fr)")).join(" ");
    const cell = (row: Record<string, unknown>, c: Column) => {
      const d = doc.createElement("div");
      d.className = c.num ? "u-vt-cell u-num" : "u-vt-cell";
      d.setAttribute("role", "cell");
      const v = opts.render ? opts.render(row, c) : row[c.key];
      if (v && typeof v === "object" && "nodeType" in (v as object)) d.append(v as Node);
      else d.textContent = c.num && typeof v === "number" ? num(v, { decimals: c.decimals }) : v === null || v === undefined ? "" : String(v);
      return d;
    };
    const drawHead = () => {
      head.textContent = "";
      head.style.gridTemplateColumns = track();
      for (const c of cols) {
        const d = doc.createElement("div");
        d.className = c.num ? "u-vt-cell u-num" : "u-vt-cell";
        d.setAttribute("role", "columnheader");
        d.textContent = c.label;
        head.append(d);
      }
    };
    let frame = 0;
    const draw = () => {
      frame = 0;
      const next = shownColumns(opts.columns, host.clientWidth || 1024, phone());
      if (next.map((c) => c.key).join("\u0000") !== cols.map((c) => c.key).join("\u0000")) {
        cols = next;
        drawHead();
        drawn = [0, 0];
        body.textContent = "";
      }
      const h = rowH();
      const top = host.getBoundingClientRect().top + head.offsetHeight;
      const w = windowOf(-top, win.innerHeight, h, rows.length, opts.overscan ?? 8);
      body.style.height = `${w.total}px`;
      if (w.start === drawn[0] && w.end === drawn[1] && h === drawnH && body.childElementCount === w.end - w.start) return arrived();
      body.textContent = "";
      for (let i = w.start; i < w.end; i++) {
        const row = rows[i]!;
        const r = doc.createElement("div");
        r.className = "u-vt-row";
        r.setAttribute("role", "row");
        r.setAttribute("aria-rowindex", String(i + 2));
        r.style.top = `${i * h}px`;
        r.style.height = `${h}px`;
        r.style.gridTemplateColumns = track();
        for (const c of cols) r.append(cell(row, c));
        if (opts.onRow) {
          r.tabIndex = 0;
          r.addEventListener("click", () => opts.onRow!(row, i));
          r.addEventListener("keydown", (e) => {
            if ((e as KeyboardEvent).key === "Enter") opts.onRow!(row, i);
          });
        }
        body.append(r);
      }
      drawn = [w.start, w.end];
      drawnH = h;
      // Under a finger a row that holds a control is taller, and one with a switch taller still (kit.css, [data-held]).
      // Said from the first one drawn and kept, so the rows' one height does not come and go as they scroll; the row at
      // the top stays there.
      const was = host.getAttribute("data-held");
      const holds = was === "seg" ? was : body.querySelectorAll(".u-seg").length ? "seg" : body.querySelectorAll(".u-btn, .u-input, .u-select").length ? "" : was;
      if (holds === null || holds === was) return arrived();
      host.setAttribute("data-held", holds);
      const now = rowH();
      if (now === h) return arrived();
      body.style.height = `${rows.length * now}px`;
      // At once, whatever `scroll-behavior` the Page sets: the rows have moved already. It ends a scroll under way, so one
      // of `scrollTo`'s is set off again, to where its row is now.
      if (top < 0) win.scrollBy({ top: (-top / h) * (now - h), behavior: "instant" });
      if (goal !== null) go(goal);
      draw();
    };
    /** How far the page is from where `scrollTo` puts a row: under the head, or as near as the page's end lets it. */
    const off = (index: number) => {
      const by = host.getBoundingClientRect().top + Math.max(0, Math.min(rows.length - 1, index)) * rowH();
      const left = doc.documentElement.scrollHeight - win.innerHeight - win.scrollY;
      return left >= 0 ? Math.min(by, left) : by;
    };
    const go = (index: number) => {
      const by = host.getBoundingClientRect().top + Math.max(0, Math.min(rows.length - 1, index)) * rowH();
      win.scrollTo({ top: win.scrollY + by });
    };
    const arrived = () => {
      if (goal !== null && Math.abs(off(goal)) <= 2) goal = null;
    };
    const letGo = () => {
      goal = null;
    };
    // A hand's, and the app's as it puts the page back where it was left (frame.ts `restore`).
    const HANDS = ["wheel", "touchstart", "pointerdown", "keydown", "pill-restore"];
    // Heard first, on the way down: a Page that calls `scrollTo` from its own key or press sets the goal after this.
    for (const t of HANDS) win.addEventListener(t, letGo, { capture: true, passive: true });
    const soon = () => {
      if (!frame) frame = win.requestAnimationFrame(draw);
    };
    win.addEventListener("scroll", soon, { passive: true });
    win.addEventListener("resize", soon);
    const ro = win.ResizeObserver ? new win.ResizeObserver(soon) : null;
    if (ro) ro.observe(host);
    host.setAttribute("aria-rowcount", String(rows.length + 1));
    draw();
    return {
      update(next) {
        rows = Array.isArray(next) ? next : [];
        host.setAttribute("aria-rowcount", String(rows.length + 1));
        drawn = [0, 0];
        draw();
      },
      scrollTo(index) {
        // Kept until it is there, or a hand moves the page: rows grown on the way (above) would leave it short.
        goal = host.getAttribute("data-held") === "seg" || Math.abs(off(index)) <= 2 ? null : index;
        go(index);
      },
      range: () => [drawn[0], drawn[1]],
      destroy() {
        win.removeEventListener("scroll", soon);
        win.removeEventListener("resize", soon);
        for (const t of HANDS) win.removeEventListener(t, letGo, { capture: true });
        if (ro) ro.disconnect();
        if (frame) win.cancelAnimationFrame(frame);
        host.removeAttribute("data-held");
        host.textContent = "";
      },
    };
  };

  const kanban = (root: Element, opts: KanbanOpts = {}): KanbanHandle => {
    const host = root as HTMLElement;
    const cols = () => Array.from(host.querySelectorAll<HTMLElement>(".u-kcol"));
    const segs = () => Array.from(host.querySelectorAll<HTMLElement>(".u-kanban-seg [data-col]"));
    const cardsOf = () => Array.from(host.querySelectorAll<HTMLElement>(".u-kcard[data-id]"));
    const show = (col: string) => {
      for (const c of cols()) c.setAttribute("data-active", String(c.getAttribute("data-col") === col));
      for (const b of segs()) b.setAttribute("aria-pressed", String(b.getAttribute("data-col") === col));
    };
    const first = cols()[0];
    if (first && !cols().some((c) => c.getAttribute("data-active") === "true")) show(first.getAttribute("data-col") || "");
    // What a column is called: its switcher button's words, its `data-label`, its header, else its `data-col`.
    const nameOf = (col: HTMLElement) => {
      const id = col.getAttribute("data-col") || "";
      const seg = segs().find((b) => b.getAttribute("data-col") === id);
      const head = Array.from(col.children).find((c) => c.tagName === "HEADER");
      const text = (seg && seg.textContent) || col.getAttribute("data-label") || (head && head.textContent) || id;
      return text.replace(/\s+/g, " ").trim().slice(0, 200) || id;
    };
    // The app's picker, looked up when asked: `window.pill` is made after this helper.
    const pick = (o: { title: string; options: { id: string; label: string }[] }): Promise<unknown> => {
      const view = host.ownerDocument && host.ownerDocument.defaultView;
      const p = view && (view as unknown as { pill?: { select?: (o: unknown) => Promise<unknown> } }).pill;
      if (!p || typeof p.select !== "function") return Promise.reject(new Error("pill.ui: Move to needs pill.select"));
      return Promise.resolve(p.select(o));
    };
    const chosen = (v: unknown): string | null => {
      const one = Array.isArray(v) ? v[0] : v;
      if (typeof one === "string") return one;
      if (one && typeof one === "object" && typeof (one as { id?: unknown }).id === "string") return (one as { id: string }).id;
      return null;
    };
    const moveTo = (cardId: string): Promise<string | null> => {
      const card = cardsOf().find((c) => c.getAttribute("data-id") === cardId);
      if (!card) return Promise.reject(new Error(`pill.ui: no card with data-id "${String(cardId)}"`));
      const from = card.closest(".u-kcol") as HTMLElement | null;
      const here = from ? from.getAttribute("data-col") : null;
      const options = cols()
        .filter((c) => c.getAttribute("data-col") && c.getAttribute("data-col") !== here)
        .map((c) => ({ id: c.getAttribute("data-col") || "", label: nameOf(c) }));
      if (!options.length) return Promise.resolve(null);
      return pick({ title: W.moveTo, options }).then((v) => {
        const to = chosen(v);
        if (!to || !options.some((o) => o.id === to)) return null;
        if (opts.onMove) opts.onMove(cardId, to, null);
        return to;
      });
    };
    const moveOf = (e: Event) => {
      const t = e.target as Element | null;
      const ctl = t && t.closest ? (t.closest("[data-kanban-move]") as HTMLElement | null) : null;
      const card = ctl && ctl.closest ? (ctl.closest(".u-kcard[data-id]") as HTMLElement | null) : null;
      return ctl && card && host.contains(card) ? { ctl, id: card.getAttribute("data-id") || "" } : null;
    };
    // A failed pick (no picker, the person closed it) moves nothing; it is not the Page's error to see.
    const ask = (id: string) => void moveTo(id).catch(() => null);
    const onClick = (e: Event) => {
      const mv = moveOf(e);
      if (mv) {
        e.preventDefault();
        ask(mv.id);
        return;
      }
      const b = (e.target as Element).closest?.(".u-kanban-seg [data-col]");
      if (b) show(b.getAttribute("data-col") || "");
    };
    // A <button> turns Enter and Space into a click itself; any other control is given the keys here.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " " && e.key !== "Spacebar") return;
      const mv = moveOf(e);
      if (!mv || mv.ctl.tagName === "BUTTON") return;
      e.preventDefault();
      ask(mv.id);
    };
    for (const c of host.querySelectorAll<HTMLElement>("[data-kanban-move]")) {
      if (c.tagName === "BUTTON") continue;
      if (!c.hasAttribute("role")) c.setAttribute("role", "button");
      if (!c.hasAttribute("tabindex")) c.setAttribute("tabindex", "0");
    }
    let dragging: HTMLElement | null = null;
    const colOf = (e: Event) => (e.target as Element).closest?.(".u-kcol") as HTMLElement | null;
    const clear = () => cols().forEach((c) => c.removeAttribute("data-drop"));
    const onStart = (e: DragEvent) => {
      const card = (e.target as Element).closest?.(".u-kcard[data-id]") as HTMLElement | null;
      if (!card) return;
      dragging = card;
      card.setAttribute("data-dragging", "true");
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    };
    const onOver = (e: DragEvent) => {
      const col = colOf(e);
      if (!dragging || !col) return;
      e.preventDefault();
      clear();
      col.setAttribute("data-drop", "true");
    };
    const onDrop = (e: DragEvent) => {
      const col = colOf(e);
      const card = dragging;
      clear();
      // Read, then let go: a card drawn anew by the move ends its drag on a node no longer in the board, whose
      // `dragend` never reaches `host` (and a lift called off sends none), so this drag never stays the board's.
      if (card) card.removeAttribute("data-dragging");
      dragging = null;
      if (!card || !col) return;
      e.preventDefault();
      const cards = Array.from(col.querySelectorAll<HTMLElement>(".u-kcard[data-id]")).filter((c) => c !== card);
      const before = cards.find((c) => c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2 > e.clientY) ?? null;
      if (opts.onMove) opts.onMove(card.getAttribute("data-id") || "", col.getAttribute("data-col") || "", before ? before.getAttribute("data-id") : null);
    };
    const onEnd = () => {
      if (dragging) dragging.removeAttribute("data-dragging");
      dragging = null;
      clear();
    };
    // Where a browser starts no drag of its own (iPadOS Safari and its home-screen app, a phone): a card drags on its
    // pointer. A mouse or a trackpad after 10px; a finger once held still 350ms (a quick move still scrolls). The
    // column under the pointer is marked as a drag's is, and the release moves the card there, as a drop does. A drag
    // the browser does start ends this one at once; Escape lets it go.
    const doc = host.ownerDocument;
    const view = doc ? doc.defaultView : null;
    let press: { id: number; card: HTMLElement; x: number; y: number; touch: boolean; held: boolean; on: boolean; hold: ReturnType<typeof setTimeout> | 0 } | null = null;
    const colAt = (x: number, y: number) => {
      const hit = doc && typeof doc.elementFromPoint === "function" ? doc.elementFromPoint(x, y) : null;
      const col = hit && hit.closest ? (hit.closest(".u-kcol") as HTMLElement | null) : null;
      return col && host.contains(col) ? col : null;
    };
    const eatClick = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const letGo = () => {
      const p = press;
      press = null;
      if (!p) return;
      if (p.hold) clearTimeout(p.hold);
      doc.removeEventListener("pointermove", onPMove as EventListener, true);
      doc.removeEventListener("pointerup", onPUp as EventListener, true);
      doc.removeEventListener("pointercancel", onPCancel as EventListener, true);
      doc.removeEventListener("dragstart", letGo, true);
      doc.removeEventListener("keydown", onPKey as EventListener, true);
      doc.removeEventListener("contextmenu", onPCtx, true);
      if (view && typeof view.removeEventListener === "function") view.removeEventListener("blur", letGo);
      if (!p.on) return;
      p.card.removeAttribute("data-dragging");
      clear();
    };
    const onPDown = (e: PointerEvent) => {
      if (press || dragging || e.button !== 0 || e.isPrimary === false) return;
      const t = e.target as Element | null;
      if (!t || !t.closest || t.closest("[data-kanban-move], button, a, input, textarea, select, [contenteditable]")) return;
      const card = t.closest(".u-kcard[data-id]") as HTMLElement | null;
      if (!card || !host.contains(card)) return;
      const touch = e.pointerType === "touch";
      press = { id: e.pointerId, card, x: e.clientX, y: e.clientY, touch, held: !touch, on: false, hold: 0 };
      if (touch) {
        const p = press;
        p.hold = setTimeout(() => (p.held = true), 350);
      }
      doc.addEventListener("pointermove", onPMove as EventListener, true);
      doc.addEventListener("pointerup", onPUp as EventListener, true);
      doc.addEventListener("pointercancel", onPCancel as EventListener, true);
      doc.addEventListener("dragstart", letGo, true);
      doc.addEventListener("keydown", onPKey as EventListener, true);
      doc.addEventListener("contextmenu", onPCtx, true);
      // The frame losing the window (a menu, another app) takes the release with it: nothing drags on.
      if (view && typeof view.addEventListener === "function") view.addEventListener("blur", letGo);
    };
    const onPMove = (e: PointerEvent) => {
      const p = press;
      if (!p || e.pointerId !== p.id) return;
      // A mouse whose release was lost (outside the frame): nothing drags, and the next click moves nothing.
      if (!p.touch && e.buttons === 0) return void letGo();
      const far = Math.hypot(e.clientX - p.x, e.clientY - p.y);
      if (!p.on) {
        // A finger that moves before its hold is a scroll; a press that wobbles is still a click.
        if (!p.held) return void (far > 8 && letGo());
        if (e.pointerType !== "touch" && far < 10) return;
        p.on = true;
        p.card.setAttribute("data-dragging", "true");
        // No words selected along the way (a finger's long hold may have begun a selection).
        const sel = view && typeof view.getSelection === "function" ? view.getSelection() : null;
        if (sel) sel.removeAllRanges();
        try {
          p.card.setPointerCapture(e.pointerId);
        } catch {
          // The document's listeners still hear it.
        }
      }
      e.preventDefault();
      clear();
      const col = colAt(e.clientX, e.clientY);
      if (col) col.setAttribute("data-drop", "true");
    };
    const onPUp = (e: PointerEvent) => {
      const p = press;
      if (!p || e.pointerId !== p.id) return;
      const on = p.on;
      const col = on ? colAt(e.clientX, e.clientY) : null;
      letGo();
      if (!on) return;
      // Its release is no click on the card or on what it ended over.
      doc.addEventListener("click", eatClick, { capture: true, once: true });
      setTimeout(() => doc.removeEventListener("click", eatClick, true), 0);
      if (!col || !opts.onMove) return;
      const cards = Array.from(col.querySelectorAll<HTMLElement>(".u-kcard[data-id]")).filter((c) => c !== p.card);
      const before = cards.find((c) => c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2 > e.clientY) ?? null;
      opts.onMove(p.card.getAttribute("data-id") || "", col.getAttribute("data-col") || "", before ? before.getAttribute("data-id") : null);
    };
    // Only the press's own pointer taken away lets it go.
    const onPCancel = (e: PointerEvent) => {
      if (press && e.pointerId === press.id) letGo();
    };
    // A finger held, or a card lifted: the OS's long-press menu never opens over it (it would take the pointer away).
    const onPCtx = (e: Event) => {
      if (press && (press.on || (press.touch && press.held))) e.preventDefault();
    };
    const onPKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !press || !press.on) return;
      e.preventDefault();
      letGo();
    };
    // Held, a finger's moves drag the card, never the board under it: refused as a pan from its first touch (a browser
    // settles whether it may as the touch starts).
    const onTStart = () => {};
    const onTMove = (e: TouchEvent) => {
      if (press && press.held && e.cancelable) e.preventDefault();
    };
    host.addEventListener("click", onClick);
    host.addEventListener("keydown", onKey as EventListener);
    host.addEventListener("dragstart", onStart as EventListener);
    host.addEventListener("dragover", onOver as EventListener);
    host.addEventListener("drop", onDrop as EventListener);
    host.addEventListener("dragend", onEnd);
    host.addEventListener("pointerdown", onPDown as EventListener);
    host.addEventListener("touchstart", onTStart, { passive: false });
    host.addEventListener("touchmove", onTMove as EventListener, { passive: false });
    for (const c of host.querySelectorAll<HTMLElement>(".u-kcard[data-id]")) c.draggable = true;
    return {
      show,
      moveTo,
      destroy() {
        host.removeEventListener("click", onClick);
        host.removeEventListener("keydown", onKey as EventListener);
        host.removeEventListener("dragstart", onStart as EventListener);
        host.removeEventListener("dragover", onOver as EventListener);
        host.removeEventListener("drop", onDrop as EventListener);
        host.removeEventListener("dragend", onEnd);
        host.removeEventListener("pointerdown", onPDown as EventListener);
        host.removeEventListener("touchstart", onTStart);
        host.removeEventListener("touchmove", onTMove as EventListener);
        letGo();
      },
    };
  };

  // ---------------------------------------------------------------------------------------------- Kit 2
  /** An element of `doc`, its class and its words (always text). */
  const make = (doc: Document, tag: string, cls?: string, text?: string): HTMLElement => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const docOf = (el: Element, what: string): Document => {
    if (!el || !el.ownerDocument) fail(`${what}(element, options) needs an element`);
    return el.ownerDocument;
  };
  const focusOn = (e: Element | null | undefined) => {
    if (e && typeof (e as HTMLElement).focus === "function") (e as HTMLElement).focus();
  };
  const keyOf = (e: Event) => String((e as KeyboardEvent).key || "");
  const closestOf = (e: Event, sel: string) => {
    const t = e.target as Element | null;
    return t && typeof t.closest === "function" ? (t.closest(sel) as HTMLElement | null) : null;
  };
  /** Moves the one tab stop of a set of items (roving tabindex) by a key; answers the item moved to, or null. */
  const rove = (items: HTMLElement[], at: number, key: string, prev: string, next: string): HTMLElement | null => {
    if (!items.length) return null;
    let to = -1;
    if (key === next) to = Math.min(items.length - 1, at + 1);
    else if (key === prev) to = Math.max(0, at - 1);
    else if (key === "Home") to = 0;
    else if (key === "End") to = items.length - 1;
    if (to < 0) return null;
    items.forEach((it, i) => (it.tabIndex = i === to ? 0 : -1));
    return items[to]!;
  };

  const filterBar = (el: Element, first: FilterBarOpts): Kit2Handle<FilterBarOpts> => {
    const doc = docOf(el, "filterBar");
    if (!first || typeof first.label !== "string" || !first.label) fail("filterBar(element, { label }) needs a label");
    let o: FilterBarOpts = { ...first };
    let query = typeof o.query === "string" ? o.query : "";
    let tab: string | null = o.active ?? (o.tabs && o.tabs[0] ? o.tabs[0].id : null);
    const host = el as HTMLElement;
    host.classList.add("u-filterbar");
    host.setAttribute("role", "search");
    host.textContent = "";
    const field = make(doc, "label", "u-filterbar-q");
    const icon = make(doc, "pill-icon");
    icon.setAttribute("name", "search");
    icon.setAttribute("aria-hidden", "true");
    const input = make(doc, "input", "u-input") as HTMLInputElement;
    input.setAttribute("type", "search");
    input.setAttribute("data-pill-transient", "");
    field.append(icon, input);
    const cap = make(doc, "kbd", "u-filterbar-kbd");
    cap.setAttribute("aria-hidden", "true");
    field.append(cap);
    const tabs = make(doc, "div", "u-filterbar-tabs");
    tabs.setAttribute("role", "tablist");
    const count = make(doc, "output", "u-filterbar-count");
    count.setAttribute("aria-live", "polite");
    const clear = make(doc, "button", "u-btn quiet u-filterbar-clear", W.clear);
    clear.setAttribute("type", "button");
    host.append(field, tabs, count, clear);
    const tabEls = () => tabs.children ? (Array.from(tabs.children) as HTMLElement[]) : [];
    const tell = () => {
      if (o.onChange) o.onChange({ query, tab });
    };
    const draw = () => {
      input.setAttribute("aria-label", named(W.searchIn, o.label));
      input.setAttribute("placeholder", o.placeholder || W.search);
      cap.textContent = o.shortcut || "";
      if (o.shortcut) {
        cap.removeAttribute("hidden");
        input.setAttribute("aria-keyshortcuts", o.shortcut);
      } else {
        cap.setAttribute("hidden", "");
        input.removeAttribute("aria-keyshortcuts");
      }
      if ((input as { value?: string }).value !== query) (input as { value: string }).value = query;
      tabs.setAttribute("aria-label", o.label);
      tabs.textContent = "";
      for (const t of o.tabs || []) {
        const b = make(doc, "button", "u-filterbar-tab");
        b.setAttribute("type", "button");
        b.setAttribute("role", "tab");
        b.setAttribute("data-tab", t.id);
        const on = t.id === tab;
        b.setAttribute("aria-selected", String(on));
        b.tabIndex = on ? 0 : -1;
        b.append(make(doc, "span", "u-filterbar-tl", t.label));
        if (typeof t.count === "number") b.append(make(doc, "span", "u-num", num(t.count)));
        tabs.append(b);
      }
      count.textContent = o.count || "";
      if (query) clear.removeAttribute("hidden");
      else clear.setAttribute("hidden", "");
    };
    const onInput = () => {
      query = String((input as { value?: string }).value ?? "");
      if (query) clear.removeAttribute("hidden");
      else clear.setAttribute("hidden", "");
      tell();
    };
    const onTabs = (e: Event) => {
      const b = closestOf(e, "[data-tab]");
      if (!b) return;
      tab = b.getAttribute("data-tab");
      draw();
      focusOn(tabEls().find((x) => x.getAttribute("data-tab") === tab));
      tell();
    };
    const onTabKey = (e: Event) => {
      const items = tabEls();
      const at = items.findIndex((x) => x.tabIndex === 0);
      const to = rove(items, at, keyOf(e), "ArrowLeft", "ArrowRight");
      if (!to) return;
      e.preventDefault();
      focusOn(to);
    };
    const onClear = () => {
      query = "";
      draw();
      focusOn(input);
      tell();
    };
    // The shortcut, from anywhere in the View but a field: the search box takes it.
    const onDocKey = (e: Event) => {
      if (!o.shortcut || keyOf(e) !== o.shortcut) return;
      const t = e.target as Element | null;
      if (t && typeof t.closest === "function" && t.closest("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      focusOn(input);
    };
    doc.addEventListener("keydown", onDocKey);
    input.addEventListener("input", onInput);
    tabs.addEventListener("click", onTabs);
    tabs.addEventListener("keydown", onTabKey);
    clear.addEventListener("click", onClear);
    draw();
    return {
      update(next) {
        o = { ...o, ...next };
        if (typeof next.query === "string") query = next.query;
        if (next.active !== undefined) tab = next.active;
        if (tab !== null && !(o.tabs || []).some((t) => t.id === tab)) tab = o.tabs && o.tabs[0] ? o.tabs[0].id : null;
        draw();
      },
      focus: () => focusOn(input),
      destroy() {
        doc.removeEventListener("keydown", onDocKey);
        input.removeEventListener("input", onInput);
        tabs.removeEventListener("click", onTabs);
        tabs.removeEventListener("keydown", onTabKey);
        clear.removeEventListener("click", onClear);
        host.textContent = "";
      },
    };
  };

  const dataGrid = (el: Element, first: DataGridOpts): Kit2Handle<DataGridOpts> => {
    const doc = docOf(el, "dataGrid");
    if (!first || !Array.isArray(first.columns) || !first.columns.length || !first.label) fail("dataGrid(element, { columns, rows, label })");
    let o: DataGridOpts = { ...first };
    const host = el as HTMLElement;
    host.classList.add("u-dgrid-wrap");
    host.textContent = "";
    const table = make(doc, "table", "u-table u-dgrid");
    table.setAttribute("role", "grid");
    const head = make(doc, "thead");
    const body = make(doc, "tbody");
    table.append(head, body);
    host.append(table);
    const k = () => o.key || "id";
    const rowEls = () => (body.children ? (Array.from(body.children) as HTMLElement[]) : []).filter((r) => r.hasAttribute("data-key"));
    const cellOf = (row: Record<string, unknown>, c: Column & { sub?: string }) => {
      const td = make(doc, "td", c.num ? "u-num" : undefined);
      td.setAttribute("role", "gridcell");
      td.setAttribute("data-prio", String(c.prio ?? 1));
      td.setAttribute("data-col", c.key);
      const v = o.render ? o.render(row, c) : row[c.key];
      if (v && typeof v === "object" && "nodeType" in (v as object)) td.append(v as Node);
      else if (c.sub && row[c.sub] !== undefined && row[c.sub] !== null) {
        td.classList.add("u-dgrid-two");
        td.append(make(doc, "span", "u-dgrid-t", v === null || v === undefined ? "" : String(v)), make(doc, "span", "u-dgrid-s", String(row[c.sub])));
      } else td.textContent = c.num && typeof v === "number" ? num(v, { decimals: c.decimals }) : v === null || v === undefined ? "" : String(v);
      return td;
    };
    const draw = () => {
      table.setAttribute("aria-label", o.label);
      table.setAttribute("aria-rowcount", String((o.rows || []).length + 1));
      head.textContent = "";
      const hr = make(doc, "tr");
      // A column with a plain width (`88px`, `9ch`) holds it; with any, the table lays out fixed and the rest share
      // what is left, so a long cell is cut short with an ellipsis instead of pushing the table past its pane.
      const sized = (c: Column) => typeof c.width === "string" && /^\d+(?:\.\d+)?(?:px|ch|em|rem|%)$/.test(c.width);
      if (o.columns.some(sized)) table.style.setProperty("table-layout", "fixed");
      else table.style.setProperty("table-layout", "auto");
      for (const c of o.columns) {
        const th = make(doc, "th", c.num ? "u-num" : undefined, c.label);
        th.setAttribute("scope", "col");
        th.setAttribute("data-prio", String(c.prio ?? 1));
        th.setAttribute("data-col", c.key);
        if (sized(c)) th.style.setProperty("width", c.width!);
        hr.append(th);
      }
      head.append(hr);
      body.textContent = "";
      const rows = Array.isArray(o.rows) ? o.rows : [];
      if (!rows.length) {
        const tr = make(doc, "tr", "u-dgrid-empty");
        const td = make(doc, "td", undefined, o.empty || W.empty);
        td.setAttribute("colspan", String(o.columns.length));
        tr.append(td);
        body.append(tr);
        return;
      }
      const sel = o.selected ?? null;
      const hasSel = rows.some((r) => String(r[k()]) === sel);
      rows.forEach((row, i) => {
        const id = String(row[k()]);
        const tr = make(doc, "tr");
        tr.setAttribute("data-key", id);
        tr.setAttribute("aria-rowindex", String(i + 2));
        const on = id === sel;
        tr.setAttribute("aria-selected", String(on));
        tr.tabIndex = on || (!hasSel && i === 0) ? 0 : -1;
        for (const c of o.columns) tr.append(cellOf(row, c));
        body.append(tr);
      });
    };
    const choose = (tr: HTMLElement) => {
      const id = tr.getAttribute("data-key");
      const row = (o.rows || []).find((r) => String(r[k()]) === id);
      if (!row) return;
      o = { ...o, selected: id };
      for (const r of rowEls()) {
        const on = r === tr;
        r.setAttribute("aria-selected", String(on));
        r.tabIndex = on ? 0 : -1;
      }
      if (o.onSelect) o.onSelect(row);
    };
    const onClick = (e: Event) => {
      const tr = closestOf(e, "[data-key]");
      if (tr) choose(tr);
    };
    const onKey = (e: Event) => {
      const key = keyOf(e);
      const items = rowEls();
      const here = closestOf(e, "[data-key]");
      if ((key === "Enter" || key === " ") && here) {
        e.preventDefault();
        choose(here);
        return;
      }
      const at = here ? items.indexOf(here) : items.findIndex((x) => x.tabIndex === 0);
      const to = rove(items, at, key, "ArrowUp", "ArrowDown");
      if (!to) return;
      e.preventDefault();
      focusOn(to);
    };
    body.addEventListener("click", onClick);
    body.addEventListener("keydown", onKey);
    draw();
    return {
      update(next) {
        o = { ...o, ...next };
        draw();
      },
      focus: () => focusOn(rowEls().find((r) => r.tabIndex === 0) || rowEls()[0]),
      destroy() {
        body.removeEventListener("click", onClick);
        body.removeEventListener("keydown", onKey);
        host.textContent = "";
      },
    };
  };

  const splitPane = (el: Element, first: SplitPaneOpts): Kit2Handle<SplitPaneOpts> & { show(which: "list" | "detail"): void } => {
    const doc = docOf(el, "splitPane");
    if (!first || !first.label) fail("splitPane(element, { label })");
    const host = el as HTMLElement;
    const kids = host.children ? (Array.from(host.children) as HTMLElement[]) : [];
    const list = kids.find((c) => c.classList.contains("u-split-list"));
    const detail = kids.find((c) => c.classList.contains("u-split-detail"));
    if (!list || !detail) fail("splitPane needs a .u-split-list and a .u-split-detail inside it");
    let o: SplitPaneOpts = { ...first };
    // A fixed inspector measures its own px; else the list's share in percent.
    const fixed = () => typeof o.detail === "number" && o.detail > 0;
    const lo = () => o.min ?? (fixed() ? 320 : 24);
    const hi = () => o.max ?? (fixed() ? 560 : 64);
    const clamp = (v: number) => Math.max(lo(), Math.min(hi(), Math.round(v)));
    let size = clamp(fixed() ? (o.detail as number) : typeof o.size === "number" ? o.size : 40);
    host.classList.add("u-split");
    const sep = make(doc, "div", "u-split-sep");
    sep.setAttribute("role", "separator");
    sep.setAttribute("aria-orientation", "vertical");
    sep.tabIndex = 0;
    const back = make(doc, "button", "u-btn quiet u-split-back");
    back.setAttribute("type", "button");
    if (o.backButton === false) host.append(list!, sep, detail!);
    else host.append(list!, sep, back, detail!);
    let listScroll = 0;
    const win = doc.defaultView;
    const phone = () => doc.documentElement.getAttribute("data-frame") === "phone";
    // A detail that is one wrapper of the Page's own, padded, is given what that leaves short of the pane's 24px alone
    // (kit.css, --_lead). A wrapper with a tone or an edge is a card, which stands clear of the seam itself; a row or a
    // control pads its own words. With anything beside it, words of no element too, the pane's 24px stand.
    const pads = () => {
      const bare = Array.from(detail!.childNodes ?? []).some((n) => n.nodeType === 3 && !!n.textContent?.trim());
      const w = detail!.children?.length === 1 && !bare ? detail!.children[0] : null;
      const cs = w && win && typeof win.getComputedStyle === "function" ? win.getComputedStyle(w) : null;
      const pad = cs ? parseFloat(cs.paddingInlineStart) || 0 : 0;
      const own = !!w && !!cs && pad > 0 && /^(transparent|rgba\(.*, 0\))$/.test(cs.backgroundColor) && !(parseFloat(cs.borderInlineStartWidth) > 0) && !w.matches("a, button, .u-row, .u-chip");
      if (own) detail!.style.setProperty("--_lead", `${Math.max(0, 24 - pad)}px`);
      else detail!.style.removeProperty?.("--_lead");
    };
    // Filling the frame: the split runs from where it starts to the frame's foot; each pane scrolls on its own.
    const fit = () => {
      const width = host.getBoundingClientRect().width;
      const stacked = phone() || (typeof o.stack === "number" && width > 0 && width < o.stack);
      if (stacked) host.setAttribute("data-stack", "");
      else host.removeAttribute("data-stack");
      pads();
      if (!o.fill || !win || stacked) {
        host.style.removeProperty?.("height");
        return;
      }
      const top = host.getBoundingClientRect().top + (win.scrollY || 0);
      host.style.setProperty("height", `${Math.max(240, Math.floor(win.innerHeight - top))}px`);
    };
    const draw = () => {
      host.setAttribute("data-show", o.show || "list");
      if (fixed()) {
        host.setAttribute("data-detail", "");
        host.style.setProperty("--u-split-detail", `${size}px`);
      } else {
        host.removeAttribute("data-detail");
        host.style.setProperty("--u-split", `${size}%`);
      }
      if (o.fill) host.setAttribute("data-fill", "");
      else host.removeAttribute("data-fill");
      sep.setAttribute("aria-label", named(W.resize, o.label));
      if (list!.id) sep.setAttribute("aria-controls", list!.id);
      else sep.removeAttribute("aria-controls");
      sep.setAttribute("aria-valuemin", String(lo()));
      sep.setAttribute("aria-valuemax", String(hi()));
      sep.setAttribute("aria-valuenow", String(size));
      back.textContent = o.back || W.back;
    };
    const setSize = (v: number) => {
      size = clamp(v);
      draw();
    };
    const show = (which: "list" | "detail") => {
      if (which === "detail" && win) listScroll = win.scrollY || 0;
      o = { ...o, show: which };
      draw();
      if (win && typeof win.scrollTo === "function") win.scrollTo({ top: which === "list" ? listScroll : 0 });
    };
    // A fixed inspector grows as the separator moves left; a share grows as it moves right.
    const onKey = (e: Event) => {
      const key = keyOf(e);
      const unit = fixed() ? 16 : 4;
      const step = key === "ArrowLeft" ? -unit : key === "ArrowRight" ? unit : 0;
      if (step) setSize(size + (fixed() ? -step : step));
      else if (key === "Home") setSize(lo());
      else if (key === "End") setSize(hi());
      else return;
      e.preventDefault();
    };
    let drag: { id: number; left: number; right: number; width: number } | null = null;
    const onDown = (e: Event) => {
      const p = e as PointerEvent;
      const r = host.getBoundingClientRect();
      drag = { id: p.pointerId, left: r.left, right: r.left + (r.width || 1), width: r.width || 1 };
      try {
        sep.setPointerCapture(p.pointerId);
      } catch {
        // The moves still reach the separator.
      }
      e.preventDefault();
    };
    const onMove = (e: Event) => {
      const p = e as PointerEvent;
      if (!drag || p.pointerId !== drag.id) return;
      setSize(fixed() ? drag.right - p.clientX : ((p.clientX - drag.left) / drag.width) * 100);
    };
    const onUp = () => {
      drag = null;
    };
    const onBack = () => {
      show("list");
      if (o.onBack) o.onBack();
      focusOn(list!.querySelectorAll('[aria-selected="true"]')[0] as HTMLElement | undefined);
    };
    sep.addEventListener("keydown", onKey);
    sep.addEventListener("pointerdown", onDown);
    sep.addEventListener("pointermove", onMove);
    sep.addEventListener("pointerup", onUp);
    sep.addEventListener("pointercancel", onUp);
    back.addEventListener("click", onBack);
    if (win && typeof win.addEventListener === "function") win.addEventListener("resize", fit);
    // Its own width changing (a side panel opening, the pane resized) stacks or splits it as the window's does.
    const RO = (win as (Window & { ResizeObserver?: typeof ResizeObserver }) | null)?.ResizeObserver;
    const watch = typeof RO === "function" ? new RO(() => fit()) : null;
    watch?.observe(host);
    // What the detail shows is drawn again as another row is chosen.
    const MO = (win as (Window & { MutationObserver?: typeof MutationObserver }) | null)?.MutationObserver;
    const redrawn = typeof MO === "function" ? new MO(pads) : null;
    redrawn?.observe(detail!, { childList: true });
    draw();
    fit();
    return {
      show,
      update(next) {
        o = { ...o, ...next };
        if (typeof next.detail === "number" || typeof next.size === "number") size = clamp(fixed() ? (o.detail as number) : (o.size as number));
        draw();
        fit();
      },
      focus: () => focusOn(sep),
      destroy() {
        sep.removeEventListener("keydown", onKey);
        sep.removeEventListener("pointerdown", onDown);
        sep.removeEventListener("pointermove", onMove);
        sep.removeEventListener("pointerup", onUp);
        sep.removeEventListener("pointercancel", onUp);
        back.removeEventListener("click", onBack);
        if (win && typeof win.removeEventListener === "function") win.removeEventListener("resize", fit);
        watch?.disconnect();
        redrawn?.disconnect();
        detail!.style.removeProperty?.("--_lead");
        sep.remove();
        back.remove();
        host.classList.remove("u-split");
        // Left as it was found: none of the pane's own marks or sizes stay on its element.
        for (const a of ["data-show", "data-detail", "data-fill", "data-stack"]) host.removeAttribute(a);
        for (const p of ["--u-split", "--u-split-detail", "height"]) host.style.removeProperty?.(p);
      },
    };
  };

  /** Two texts compared line by line (the longest common run kept): each line same, removed or added, in order; a
   *  removal before the addition that replaces it, so the two pair up as one changed row. */
  const diffLines = (a: string[], b: string[]) => {
    const n = a.length;
    const m = b.length;
    const t: number[][] = [];
    for (let i = 0; i <= n; i++) t.push(new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
    const out: { kind: "same" | "del" | "add"; text: string }[] = [];
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) {
        out.push({ kind: "same", text: a[i]! });
        i++;
        j++;
      } else if (j < m && (i >= n || t[i]![j + 1]! > t[i + 1]![j]!)) out.push({ kind: "add", text: b[j++]! });
      else out.push({ kind: "del", text: a[i++]! });
    }
    return out;
  };

  const diffViewer = (el: Element, first: DiffViewerOpts): Kit2Handle<DiffViewerOpts> & { changes(): number } => {
    const doc = docOf(el, "diffViewer");
    if (!first || !first.before || !first.after || !first.label) fail("diffViewer(element, { label, before, after })");
    let o: DiffViewerOpts = { ...first };
    const host = el as HTMLElement;
    host.classList.add("u-diff");
    host.setAttribute("role", "group");
    let hunks = 0;
    const lines = (s: string) => String(s ?? "").replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n").slice(0, 400);
    const side = (kind: "del" | "add" | "same", text: string | null, which: "a" | "b") => {
      const c = make(doc, "div", `u-diff-${which}`);
      if (text === null) {
        c.setAttribute("data-blank", "");
        return c;
      }
      // A gutter sign to scan by (−, +, ·), and the change said in words for assistive tech.
      const g = make(doc, "span", "u-diff-g", kind === "del" ? "\u2212" : kind === "add" ? "+" : "\u00b7");
      g.setAttribute("aria-hidden", "true");
      c.append(g);
      if (kind !== "same") c.append(make(doc, "span", "u-sr", kind === "del" ? W.removed : W.added));
      c.append(make(doc, "span", "u-diff-line", text));
      return c;
    };
    const draw = () => {
      host.setAttribute("aria-label", o.label);
      host.textContent = "";
      const ops = diffLines(lines(o.before.text), lines(o.after.text));
      const headRow = make(doc, "div", "u-diff-head");
      headRow.append(make(doc, "span", "u-diff-a", o.before.label), make(doc, "span", "u-diff-b", o.after.label));
      host.append(headRow);
      hunks = 0;
      let k = 0;
      while (k < ops.length) {
        const op = ops[k]!;
        if (op.kind === "same") {
          const row = make(doc, "div", "u-diff-row");
          row.setAttribute("data-kind", "same");
          row.append(side("same", op.text, "a"), side("same", op.text, "b"));
          k++;
          host.append(row);
        } else {
          // A run of removed lines and the run added in their place: each removed line beside the added one in its
          // place, as changed rows; what one run has more of stands alone.
          const dels: string[] = [];
          const adds: string[] = [];
          while (k < ops.length && ops[k]!.kind === "del") dels.push(ops[k++]!.text);
          while (k < ops.length && ops[k]!.kind === "add") adds.push(ops[k++]!.text);
          for (let i = 0; i < Math.max(dels.length, adds.length); i++) {
            const del = i < dels.length ? dels[i]! : null;
            const add = i < adds.length ? adds[i]! : null;
            const r = make(doc, "div", "u-diff-row");
            r.setAttribute("data-kind", del !== null && add !== null ? "change" : del !== null ? "del" : "add");
            r.setAttribute("data-hunk", String(hunks++));
            r.tabIndex = -1;
            r.append(side("del", del, "a"), side("add", add, "b"));
            host.append(r);
          }
        }
      }
      host.setAttribute("data-changes", String(hunks));
    };
    // Up and Down step from change to change.
    const onKey = (e: Event) => {
      const key = keyOf(e);
      if (key !== "ArrowDown" && key !== "ArrowUp") return;
      const all = (host.children ? (Array.from(host.children) as HTMLElement[]) : []).filter((r) => r.hasAttribute("data-hunk"));
      if (!all.length) return;
      const here = closestOf(e, "[data-hunk]");
      const at = here ? all.indexOf(here) : -1;
      const to = all[key === "ArrowDown" ? Math.min(all.length - 1, at + 1) : Math.max(0, at - 1)];
      e.preventDefault();
      focusOn(to);
    };
    host.addEventListener("keydown", onKey);
    draw();
    return {
      changes: () => hunks,
      update(next) {
        o = { ...o, ...next };
        draw();
      },
      focus: () => focusOn((host.children ? (Array.from(host.children) as HTMLElement[]) : []).find((r) => r.hasAttribute("data-hunk"))),
      destroy() {
        host.removeEventListener("keydown", onKey);
        host.textContent = "";
      },
    };
  };

  const timeline = (el: Element, first: TimelineOpts): Kit2Handle<TimelineOpts> => {
    const doc = docOf(el, "timeline");
    if (!first || !first.label || !Array.isArray(first.events)) fail("timeline(element, { label, events })");
    let o: TimelineOpts = { ...first };
    const host = el as HTMLElement;
    host.textContent = "";
    const list = make(doc, "ol", "u-timeline");
    host.append(list);
    const draw = () => {
      list.setAttribute("aria-label", o.label);
      list.textContent = "";
      for (const ev of o.events || []) {
        const li = make(doc, "li", "u-tl-ev");
        li.setAttribute("data-id", String(ev.id));
        const at = make(doc, "time", "u-tl-at u-num", String(ev.at));
        const words = make(doc, "div", "u-tl-w");
        words.append(make(doc, "span", "u-tl-t", String(ev.title)));
        if (ev.detail) words.append(make(doc, "span", "u-tl-d", String(ev.detail)));
        li.append(at, words);
        list.append(li);
      }
    };
    draw();
    return {
      update(next) {
        o = { ...o, ...next };
        draw();
      },
      focus: () => focusOn(list.children ? (list.children[0] as HTMLElement | undefined) : undefined),
      destroy() {
        host.textContent = "";
      },
    };
  };

  const notYet = (): never => fail("not in this build");

  return Object.freeze({
    num, windowOf, shownColumns, virtualTable, kanban, filterBar, dataGrid, splitPane, diffViewer, timeline,
    groupedList: notYet, tabs: notYet, splitButton: notYet, checksLedger: notYet, agentActivity: notYet, patchViewer: notYet, ago: notYet,
  });
}
