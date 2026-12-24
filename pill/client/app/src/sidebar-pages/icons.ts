// The curated icons a Page draws with `<pill-icon name="...">`: outline strokes on a 24 grid, in the text colour.
// No other icon, no emoji, no external picture. The same names are the only icons a Page's sidebar row may take.

/** Each icon's SVG body (paths only; the element supplies the <svg>, its viewBox and the stroke). */
export const ICONS: Record<string, string> = {
  "layout-dashboard": '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  "bar-chart": '<path d="M4 20h16"/><path d="M7 16v-5"/><path d="M12 16V6"/><path d="M17 16v-8"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9.5h18"/><path d="M3 15h18"/><path d="M9.5 9.5V20"/>',
  kanban: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 7v8"/><path d="M12 7v4"/><path d="M16 7v10"/>',
  inbox: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5.5 5h13L21 13v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6z"/>',
  bug: '<rect x="8" y="7" width="8" height="13" rx="4"/><path d="M9.5 7.5 8 4.5"/><path d="m14.5 7.5 1.5-3"/><path d="M8 12H4"/><path d="M20 12h-4"/><path d="M8 16.5l-3.5 2"/><path d="m16 16.5 3.5 2"/><path d="M12 11v9"/>',
  "git-pull-request": '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7"/><path d="M18 15.5V9a3 3 0 0 0-3-3h-4"/><path d="m13 3.5-2.5 2.5L13 8.5"/>',
  wallet: '<path d="M19 7V5.5A1.5 1.5 0 0 0 17.5 4h-12A2.5 2.5 0 0 0 3 6.5v11A2.5 2.5 0 0 0 5.5 20h14a1.5 1.5 0 0 0 1.5-1.5v-10A1.5 1.5 0 0 0 19.5 7H5.5A2.5 2.5 0 0 1 3 4.5"/><path d="M16.5 13.5h.01"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18"/><path d="M8 3v4"/><path d="M16 3v4"/>',
  "check-square": '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m8 12 3 3 5-6"/>',
  terminal: '<path d="m5 7 5 5-5 5"/><path d="M12 18h7"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  database: '<ellipse cx="12" cy="5.5" rx="8" ry="2.5"/><path d="M4 5.5v13c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5v-13"/><path d="M4 12c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5"/>',
  layers: '<path d="m12 3 9 4.5-9 4.5-9-4.5z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>',
  sliders: '<path d="M4 6h9"/><path d="M17 6h3"/><circle cx="15" cy="6" r="2"/><path d="M4 12h3"/><path d="M11 12h9"/><circle cx="9" cy="12" r="2"/><path d="M4 18h11"/><path d="M19 18h1"/><circle cx="17" cy="18" r="2"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>',
  "file-text": '<path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5"/><path d="M9 13h6"/><path d="M9 17h6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  tag: '<path d="M3 12.6V4.5A1.5 1.5 0 0 1 4.5 3h8.1a1.5 1.5 0 0 1 1 .4l7 7a1.5 1.5 0 0 1 0 2.1l-8.1 8.1a1.5 1.5 0 0 1-2.1 0l-7-7a1.5 1.5 0 0 1-.4-1z"/><path d="M8 8h.01"/>',
  bookmark: '<path d="M6 3.5A.5.5 0 0 1 6.5 3h11a.5.5 0 0 1 .5.5V21l-6-4-6 4z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  folder: '<path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.4a1.5 1.5 0 0 1 1.1.5L11.5 8h8A1.5 1.5 0 0 1 21 9.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8"/><path d="M18.5 14.2A6.5 6.5 0 0 1 21.5 20"/>',
  "book-open": '<path d="M12 7c-1.8-1.4-4.2-2-6.5-2H4a1 1 0 0 0-1 1v11.5a1 1 0 0 0 1 1h1.5c2.3 0 4.7.6 6.5 2"/><path d="M12 7c1.8-1.4 4.2-2 6.5-2H20a1 1 0 0 1 1 1v11.5a1 1 0 0 1-1 1h-1.5c-2.3 0-4.7.6-6.5 2"/><path d="M12 7v13.5"/>',
  shield: '<path d="M12 3 19 6v5.5c0 4.3-2.9 7.9-7 9.5-4.1-1.6-7-5.2-7-9.5V6z"/><path d="m9 12 2 2 4-4"/>',
  message: '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H9.5L4 20z"/><path d="M8.5 9h7"/><path d="M8.5 12h4.5"/>',
};

export const ICON_NAMES: readonly string[] = Object.freeze(Object.keys(ICONS));

/**
 * Defines `<pill-icon>` in the frame it runs in. Runs inside the Page's frame (serialized into the bootstrap), so it
 * names nothing outside itself. An unknown name draws nothing and says so once on the console.
 */
export function defineIcons(icons: Record<string, string>, win: typeof globalThis = globalThis): void {
  const ce = (win as unknown as { customElements?: CustomElementRegistry }).customElements;
  const Base = (win as unknown as { HTMLElement?: typeof HTMLElement }).HTMLElement;
  if (!ce || !Base || ce.get("pill-icon")) return;
  const warned = new Set<string>();
  const NS = "http://www.w3.org/2000/svg";
  const draw = (el: HTMLElement) => {
    const name = el.getAttribute("name") || "";
    const body = Object.prototype.hasOwnProperty.call(icons, name) ? icons[name] : undefined;
    el.setAttribute("aria-hidden", el.hasAttribute("label") ? "false" : "true");
    if (el.hasAttribute("label")) {
      el.setAttribute("role", "img");
      el.setAttribute("aria-label", el.getAttribute("label") || "");
    }
    if (body === undefined) {
      el.textContent = "";
      if (!warned.has(name)) {
        warned.add(name);
        console.warn(`pill-icon: no icon named "${name}". Icons: ${Object.keys(icons).join(", ")}`);
      }
      return;
    }
    // The bodies are the kit's own constants, never the Page's words.
    el.innerHTML = `<svg xmlns="${NS}" viewBox="0 0 24 24" focusable="false">${body}</svg>`;
  };
  class PillIcon extends Base {
    static get observedAttributes() {
      return ["name", "label"];
    }
    connectedCallback() {
      draw(this);
    }
    attributeChangedCallback() {
      if (this.isConnected) draw(this);
    }
  }
  ce.define("pill-icon", PillIcon);
}
