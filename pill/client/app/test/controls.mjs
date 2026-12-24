// No control left as the browser drew it: every text field, select and
// button on screen takes its fill and its font from a part. A control the
// parts' rules never reached keeps the browser's own background or font,
// as an answer field once did inside a thread.
//
// `bareControls` is page code: run it in the app (it returns the bare ones).
// It compares each control with one of the same kind drawn in a shadow
// root, where the page's rules do not reach: matching its background, or
// its font, means no part styled it.

export const bareControls = `(() => {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-9999px;top:0";
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: "open" });
  const probe = {};
  const look = (el) => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, font: s.fontFamily };
  };
  const kindOf = (el) => el.tagName.toLowerCase() + (el.tagName === "INPUT" ? ":" + (el.type || "text") : "");
  const bare = [];
  for (const el of document.querySelectorAll("input, textarea, select, button")) {
    if (el.closest("[aria-hidden=true]")) continue;
    if (el.tagName === "INPUT" && /^(checkbox|radio|hidden)$/.test(el.type)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || getComputedStyle(el).visibility === "hidden") continue;
    const k = kindOf(el);
    if (!probe[k]) {
      const p = document.createElement(el.tagName.toLowerCase());
      if (el.tagName === "INPUT") p.type = el.type;
      root.appendChild(p);
      probe[k] = look(p);
    }
    const mine = look(el);
    const why = [];
    if (mine.bg === probe[k].bg && mine.bg !== "rgba(0, 0, 0, 0)") why.push("the browser's background " + mine.bg);
    if (mine.font === probe[k].font) why.push("the browser's font " + mine.font);
    if (why.length) bare.push({ control: k, class: el.className || "", label: el.getAttribute("aria-label") || el.textContent.trim().slice(0, 40), why: why.join(", ") });
  }
  host.remove();
  return bare;
})()`;

// An opened surface (a menu, popover, picker, sheet or dialog) the person can
// see whole and read: inside the window, on top of everything at its corners
// and its centre (what the browser hits there is the surface or inside it),
// and every line of its words at least 4.5:1 against what is behind them.
//
// `surface(selector)` is page code: run it in the app; it returns what is
// wrong (empty when nothing is), or ["not open"].
export const surface = (selector) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return ["not open"];
  const r = el.getBoundingClientRect();
  const bad = [];
  if (r.width < 4 || r.height < 4) return ["no size " + JSON.stringify(r)];
  const W = innerWidth, H = innerHeight;
  if (r.left < -0.5 || r.top < -0.5 || r.right > W + 0.5 || r.bottom > H + 0.5) bad.push("outside the window " + JSON.stringify([Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom), W, H]));
  // Each corner tried just inside its rounding (a point within 0.29 of the radius of a round corner is outside it).
  const cs = getComputedStyle(el);
  const d = (k) => 3 + 0.3 * Math.min(parseFloat(cs[k]) || 0, r.width / 2, r.height / 2);
  const [tl, tr, bl, br] = ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomLeftRadius", "borderBottomRightRadius"].map(d);
  const pts = [[r.left + tl, r.top + tl], [r.right - tr, r.top + tr], [r.left + bl, r.bottom - bl], [r.right - br, r.bottom - br], [(r.left + r.right) / 2, (r.top + r.bottom) / 2]];
  for (const [x, y] of pts) {
    if (x < 0 || y < 0 || x > W || y > H) continue;
    const hit = document.elementFromPoint(x, y);
    if (!hit || !(hit === el || el.contains(hit))) bad.push("under another surface at " + Math.round(x) + "," + Math.round(y) + ": " + (hit ? hit.tagName.toLowerCase() + "." + String(hit.className).slice(0, 40) : "nothing"));
  }
  const rgb = (c) => { const m = c.match(/[\\d.]+/g) ?? []; return { r: +m[0], g: +m[1], b: +m[2], a: m[3] === undefined ? 1 : +m[3] }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const behind = (n) => { for (let e = n; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.a > 0.5) return c; } return rgb(getComputedStyle(document.body).backgroundColor); };
  const seen = new Set();
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    const p = t.parentElement;
    if (!t.textContent.trim() || !p || seen.has(p)) continue;
    seen.add(p);
    const s = getComputedStyle(p);
    const pr = p.getBoundingClientRect();
    if (pr.width < 1 || pr.height < 1 || s.visibility === "hidden" || p.closest(".sr,[hidden],[aria-hidden=true]")) continue;
    const fg = rgb(s.color), bg = behind(p);
    const a = fg.a * Number(s.opacity || 1);
    const mix = { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a) };
    const [l1, l2] = [lum(mix), lum(bg)].sort((x, y) => y - x);
    const ratio = (l1 + 0.05) / (l2 + 0.05);
    if (ratio < 4.5) bad.push("contrast " + ratio.toFixed(2) + " for " + JSON.stringify(t.textContent.trim().slice(0, 30)));
  }
  return bad;
})()`;

/**
 * What in the text of everything `selector` matches a member should never read: a row's raw id (`rl_`, `rul_`,
 * `pb_`, `mbr_`, `plc_`...) or a command's name (`role.update`, `project.set_rule`). Evaluates to the matches.
 */
export const internals = (selector) => `(() => {
  const words = [...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.textContent).join("\\n");
  return [...(words.match(/\\b(?:rl|rul|pb|mbr|plc|prj|thr|ask|rol)_[0-9A-Za-z]+/g) ?? []), ...(words.match(/\\b[a-z]+(?:_[a-z]+)*\\.[a-z]+(?:_[a-z]+)*\\b/g) ?? [])];
})()`;
