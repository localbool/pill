// Pill's card kit: what an agent's own mini-app page is given when it is made with `kit: 1`, so a page of a few plain
// elements looks and moves as Pill's own cards do. One script and one style sheet, built into the hub
// (`tools/gen-card-kit.mjs` writes both to `crates/hub/src/cards/kit`), which puts them after the page's policy and
// bridge and before the page's own words. So it holds under the frame's policy as it is: `default-src 'none'`, inline
// script and style alone, nothing fetched, nothing read from a string as code.
//
//   <pill-figure value="1240" currency="AED"></pill-figure>        a figure whose digits roll to the next (`.value = 1300`)
//   <pill-chart></pill-chart>                                      `.series = [{ name, values, hue }]`, stacked areas; `.labels = [...]`
//   <pill-tabs options="5 years,10 years" value="0"></pill-tabs>   one of a few, `.value` its place; says `change`
//   button, input, select, table                                   the page's own, dressed by the style sheet
//
// The geometry is the app's own (`../plot.ts`), never a second copy of it.

import "number-flow";
import type NumberFlow from "number-flow";
import { HUGE, decimalsFor, digits, said, signOf } from "../num";
import { nearestAt, paths, scaleOf } from "../plot";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const HUES = ["blue", "teal", "violet", "lime", "pink", "green"];
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", words = ""): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (words) e.textContent = words;
  return e;
};
const numeric = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);

// The app reads right to left: its frame is named so (`chat/InAppCard.tsx`), as a page in it cannot ask. Said before the
// page's own `<html>` is read, so before anything is drawn.
const root = document.documentElement;
if (window.name === "pill-kit-rtl") root.dir = "rtl";
// At its own link nothing is round it: the page is its own ground.
if (window.parent === window) root.dataset.alone = "";

class PillFigure extends HTMLElement {
  static observedAttributes = ["value", "currency", "unit", "decimals"];
  private flow: NumberFlow | null = null;
  private signs: string | null = null;
  private wait = 0;
  private last = 0;
  get value(): number {
    return numeric(this.getAttribute("value"));
  }
  set value(v: number) {
    this.setAttribute("value", String(v));
  }
  connectedCallback() {
    this.put();
  }
  attributeChangedCallback() {
    cancelAnimationFrame(this.wait);
    this.wait = requestAnimationFrame(() => this.isConnected && this.put());
  }
  private put() {
    const cur = this.getAttribute("currency") ?? "";
    const unit = this.getAttribute("unit") ?? "";
    const given = this.getAttribute("decimals");
    const n = { value: this.value, currency: cur, unit, decimals: decimalsFor(this.value, [], given === null ? null : Number(given), cur) };
    const { sign, code } = signOf(cur);
    // Past what digits can show, a power of ten in words; made again for that, and for another currency or unit.
    const huge = Math.abs(n.value) >= HUGE;
    const signs = `${cur} ${unit} ${huge}`;
    const lead = `${n.value < 0 ? "\u2212" : ""}${sign}`;
    if (this.signs !== signs) {
      this.signs = signs;
      this.flow = huge ? null : document.createElement("number-flow");
      this.replaceChildren(...(code ? [make("small", "code", code)] : []), this.flow ?? make("span"), ...(unit ? [make("small", unit === "%" ? "unit tight" : "unit", unit)] : []));
      this.setAttribute("role", "img");
    }
    this.setAttribute("aria-label", said(n));
    // Its width in ems, near enough and never short: a digit is 0.64 of one, its code and unit 0.42 of that size.
    const small = (code ? code.length + 1.3 : 0) + (unit ? unit.length + 1 : 0);
    const text = `${lead}${digits(n.value, n.decimals)}`;
    this.style.setProperty("--big", (text.length * 0.64 + small * 0.42 * 0.8).toFixed(2));
    const f = this.flow;
    if (!f) return void (this.querySelector("span")!.textContent = text);
    f.locales = "en-US";
    f.format = { minimumFractionDigits: n.decimals, maximumFractionDigits: n.decimals };
    // The minus before the currency's sign, as money is written.
    f.numberPrefix = lead || undefined;
    // A hand still moving (a range dragged) reads each figure as it is; a single change rolls.
    const now = performance.now();
    f.animated = now - this.last > 160;
    this.last = now;
    f.transformTiming = f.spinTiming = { duration: 360, easing: EASE };
    f.update(Math.abs(n.value));
  }
}

interface Series {
  name: string;
  values: number[];
  hue?: string;
}
const NS = "http://www.w3.org/2000/svg";
class PillChart extends HTMLElement {
  private data: Series[] = [];
  private names: string[] = [];
  private at: number | null = null;
  private heard = false;
  get series(): Series[] {
    return this.data;
  }
  set series(s: Series[]) {
    // As many points to each as the longest has, every one a number: a short one is nothing past its end.
    const given = (Array.isArray(s) ? s : []).filter((one) => Array.isArray(one?.values) && one.values.length);
    const n = Math.max(0, ...given.map((one) => one.values.length));
    this.data = given.map((one) => ({ ...one, name: String(one.name ?? ""), values: Array.from({ length: n }, (_, i) => numeric(one.values[i])) }));
    this.draw();
  }
  get labels(): string[] {
    return this.names;
  }
  /** What stands under each point: a year, a day. */
  set labels(l: string[]) {
    this.names = (Array.isArray(l) ? l : []).map(String);
    this.draw();
  }
  connectedCallback() {
    if (!this.heard) {
      this.heard = true;
      this.addEventListener("pointermove", (e) => {
        const r = this.getBoundingClientRect();
        const n = this.data[0]?.values.length ?? 0;
        if (n && r.width) this.point(nearestAt((e.clientX - r.left) / r.width, n));
      });
      for (const t of ["pointerleave", "pointerup", "pointercancel"]) this.addEventListener(t, () => this.point(null));
    }
    this.draw();
  }
  private point(i: number | null) {
    if (i === this.at) return;
    this.at = i;
    this.style.setProperty("--x", String(i === null ? 1 : i / Math.max(1, (this.data[0]?.values.length ?? 2) - 1)));
    this.toggleAttribute("data-on", i !== null);
    this.dispatchEvent(new CustomEvent("point", { detail: i, bubbles: true }));
  }
  private draw() {
    if (!this.isConnected) return;
    if (!this.data.length) return void this.replaceChildren();
    const h = numeric(this.getAttribute("height")) || 140;
    const n = this.data[0]!.values.length;
    // Stacked: each series stands on the ones before it, the first at the foot.
    const tops: number[][] = [];
    this.data.forEach((s, k) => tops.push(s.values.map((v, i) => v + (tops[k - 1]?.[i] ?? 0))));
    const scale = scaleOf(tops.flat(), [0], 0.06, 0);
    let svg = this.querySelector("svg");
    if (!svg) {
      svg = document.createElementNS(NS, "svg");
      svg.setAttribute("preserveAspectRatio", "none");
      svg.setAttribute("aria-hidden", "true");
      this.append(svg, make("i", "hair"), make("div", "ends"));
      this.setAttribute("role", "img");
    }
    const last = (s: Series) => `${s.name} ${digits(s.values[n - 1]!, decimalsFor(s.values[n - 1]!, [], null))}`.trim();
    if (!this.title) this.setAttribute("aria-label", this.data.map(last).join(", "));
    svg.setAttribute("viewBox", `0 0 1000 ${h}`);
    svg.style.height = `${h}px`;
    const want = this.data.length * 2;
    while (svg.childElementCount < want) svg.append(document.createElementNS(NS, "path"));
    while (svg.childElementCount > want) svg.lastElementChild!.remove();
    // The tallest first, each lower one over it.
    this.data
      .map((s, k) => ({ s, k }))
      .reverse()
      .forEach(({ s, k }, order) => {
        const d = paths(tops[k]!, scale, h);
        const hue = `var(--${HUES.includes(s.hue ?? "") ? s.hue : (HUES[k] ?? "quiet")})`;
        [d.area, d.line].forEach((path, i) => {
          const el = svg!.children[order * 2 + i] as SVGPathElement;
          el.setAttribute("d", path);
          el.setAttribute("class", i ? "edge" : "wash");
          el.style.setProperty("--k", hue);
        });
      });
    this.querySelector(".ends")!.replaceChildren(make("span", "", this.names[0] ?? ""), make("span", "", this.names[n - 1] ?? ""));
    if (this.at === null) this.style.setProperty("--x", "1");
  }
}

class PillTabs extends HTMLElement {
  private keys: HTMLButtonElement[] = [];
  get value(): number {
    return numeric(this.getAttribute("value"));
  }
  set value(v: number) {
    this.pick(numeric(v), false);
  }
  connectedCallback() {
    if (this.keys.length) return;
    const names = (this.getAttribute("options") ?? "").split(",").map((s) => s.trim());
    this.setAttribute("role", "radiogroup");
    this.style.setProperty("--n", String(names.length));
    this.keys = names.map((name, i) => {
      const b = make("button", "", name);
      b.type = "button";
      // Its own words' way: "5 years" is that on a page that reads right to left too.
      b.dir = "auto";
      b.setAttribute("role", "radio");
      b.onclick = () => this.pick(i, true);
      b.onkeydown = (e) => {
        const side = getComputedStyle(this).direction === "rtl" ? -1 : 1;
        const go = e.key === "ArrowRight" ? side : e.key === "ArrowLeft" ? -side : e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        if (!go) return;
        e.preventDefault();
        const to = (i + go + names.length) % names.length;
        this.pick(to, true);
        this.keys[to]!.focus();
      };
      return b;
    });
    this.replaceChildren(make("i", "thumb"), ...this.keys);
    this.pick(this.value, false);
  }
  private pick(to: number, tell: boolean) {
    const i = this.keys.length ? Math.max(0, Math.min(this.keys.length - 1, Math.round(to))) : to;
    const was = this.value;
    this.setAttribute("value", String(i));
    this.style.setProperty("--i", String(i));
    this.keys.forEach((b, k) => {
      b.setAttribute("aria-checked", String(k === i));
      b.tabIndex = k === i ? 0 : -1;
    });
    if (tell && i !== was) this.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

// A range's own fill, kept beside its thumb: the one thing the style sheet cannot know. As it moves; and after a press,
// or as a range is put in the page, for the page may have set one itself.
const fill = (r: HTMLInputElement) => {
  const lo = numeric(r.min);
  const hi = r.max === "" ? 100 : numeric(r.max);
  r.style.setProperty("--f", String(hi > lo ? (Number(r.value) - lo) / (hi - lo) : 0));
};
let sweeping = 0;
const sweep = () => {
  sweeping ||= requestAnimationFrame(() => {
    sweeping = 0;
    document.querySelectorAll<HTMLInputElement>("input[type=range]").forEach(fill);
  });
};
document.addEventListener("input", (e) => e.target instanceof HTMLInputElement && e.target.type === "range" && fill(e.target), true);
for (const on of ["input", "change", "click", "reset", "DOMContentLoaded"]) document.addEventListener(on, sweep);
new MutationObserver(sweep).observe(root, { childList: true, subtree: true });

customElements.define("pill-figure", PillFigure);
customElements.define("pill-chart", PillChart);
customElements.define("pill-tabs", PillTabs);
