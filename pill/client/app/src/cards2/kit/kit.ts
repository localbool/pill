// Pill's card kit: what an agent's own mini-app page is given, so a page made of a few plain elements looks and moves as
// Pill's own cards do. One script and one style sheet, both put into the page by the hub before the page's own words,
// so it holds under the frame's policy as it is: `default-src 'none'`, inline script and style alone, nothing fetched.
//
//   <pill-figure value="1240" currency="AED"></pill-figure>    a figure whose digits roll to the next (`.value = 1300`)
//   <pill-chart></pill-chart>                                  `.series = [{ name, values, hue }]`, stacked areas or `kind="bars"`
//   <pill-tabs options="5 years,10 years" value="0"></pill-tabs>   one of a few; says `change`
//   button, input, select, table                               the page's own, dressed by the style sheet
//
// The geometry is the app's own (`../plot.ts`), never a second copy of it.

import "number-flow";
import type NumberFlow from "number-flow";
import { decimalsFor, said, signOf } from "../num";
import { nearestAt, paths, scaleOf } from "../plot";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", words = ""): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (words) e.textContent = words;
  return e;
};

class PillFigure extends HTMLElement {
  static observedAttributes = ["value", "currency", "unit", "decimals"];
  private flow: NumberFlow | null = null;
  private wait = 0;
  private last = 0;
  get value(): number {
    return Number(this.getAttribute("value") ?? 0);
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
    if (!this.flow) {
      const { code } = signOf(cur);
      if (code) this.append(make("small", "code", code));
      this.flow = document.createElement("number-flow");
      this.append(this.flow);
      if (unit) this.append(make("small", "unit", unit));
      this.setAttribute("role", "img");
    }
    this.setAttribute("aria-label", said(n));
    const f = this.flow;
    f.locales = "en-US";
    f.format = { minimumFractionDigits: n.decimals, maximumFractionDigits: n.decimals };
    f.numberPrefix = signOf(cur).sign || undefined;
    // A hand still moving (a range dragged) reads each figure as it is; a single change rolls.
    const now = performance.now();
    f.animated = now - this.last > 160;
    this.last = now;
    f.transformTiming = f.spinTiming = { duration: 360, easing: EASE };
    f.update(n.value);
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
  get series(): Series[] {
    return this.data;
  }
  set series(s: Series[]) {
    this.data = s;
    this.draw();
  }
  /** What stands under each point: a year, a day. */
  set labels(l: string[]) {
    this.names = l;
    this.draw();
  }
  connectedCallback() {
    this.addEventListener("pointermove", (e) => {
      const r = this.getBoundingClientRect();
      const n = this.data[0]?.values.length ?? 0;
      if (n) this.point(nearestAt((e.clientX - r.left) / r.width, n));
    });
    for (const t of ["pointerleave", "pointerup", "pointercancel"]) this.addEventListener(t, () => this.point(null));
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
    if (!this.isConnected || !this.data.length) return;
    const h = Number(this.getAttribute("height") ?? 140);
    const n = this.data[0]!.values.length;
    // Stacked: each series stands on the ones before it, the first at the foot.
    const tops: number[][] = [];
    this.data.forEach((s, k) => tops.push(s.values.map((v, i) => v + (tops[k - 1]?.[i] ?? 0))));
    const scale = scaleOf(tops.at(-1)!, [0], 0.06, 0);
    let svg = this.querySelector("svg");
    if (!svg) {
      svg = document.createElementNS(NS, "svg");
      svg.setAttribute("preserveAspectRatio", "none");
      svg.setAttribute("aria-hidden", "true");
      this.append(svg, make("i", "hair"));
      this.append(make("div", "ends"));
    }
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
        const hue = `var(--${s.hue ?? ["blue", "teal", "violet", "lime", "pink", "green"][k] ?? "quiet"})`;
        const [wash, edge] = [svg!.children[order * 2]!, svg!.children[order * 2 + 1]!];
        wash.setAttribute("d", d.area);
        wash.setAttribute("class", "wash");
        wash.setAttribute("style", `--k:${hue}`);
        edge.setAttribute("d", d.line);
        edge.setAttribute("class", "edge");
        edge.setAttribute("style", `--k:${hue}`);
      });
    const ends = this.querySelector(".ends")!;
    ends.replaceChildren(make("span", "", this.names[0] ?? ""), make("span", "", this.names[n - 1] ?? ""));
    if (this.at === null) this.style.setProperty("--x", "1");
  }
}

class PillTabs extends HTMLElement {
  get value(): number {
    return Number(this.getAttribute("value") ?? 0);
  }
  connectedCallback() {
    const names = (this.getAttribute("options") ?? "").split(",").map((s) => s.trim());
    this.setAttribute("role", "radiogroup");
    this.style.setProperty("--n", String(names.length));
    this.append(make("i", "thumb"));
    names.forEach((name, i) => {
      const b = make("button", "", name);
      b.type = "button";
      b.setAttribute("role", "radio");
      b.onclick = () => this.pick(i, true);
      b.onkeydown = (e) => {
        const go = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!go) return;
        e.preventDefault();
        const to = (i + go + names.length) % names.length;
        this.pick(to, true);
        this.querySelectorAll("button")[to]!.focus();
      };
      this.append(b);
    });
    this.pick(this.value, false);
  }
  private pick(i: number, tell: boolean) {
    this.setAttribute("value", String(i));
    this.style.setProperty("--i", String(i));
    this.querySelectorAll("button").forEach((b, k) => {
      b.setAttribute("aria-checked", String(k === i));
      b.tabIndex = k === i ? 0 : -1;
    });
    if (tell) this.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

// A range's own fill, kept beside its thumb: the one thing the style sheet cannot know.
const fill = (e: Event | { target: unknown }) => {
  const r = e.target;
  if (r instanceof HTMLInputElement && r.type === "range") r.style.setProperty("--f", String((Number(r.value) - Number(r.min || 0)) / (Number(r.max || 100) - Number(r.min || 0) || 1)));
};
document.addEventListener("input", fill, true);
document.addEventListener("DOMContentLoaded", () => document.querySelectorAll("input[type=range]").forEach((target) => fill({ target })));

customElements.define("pill-figure", PillFigure);
customElements.define("pill-chart", PillChart);
customElements.define("pill-tabs", PillTabs);
