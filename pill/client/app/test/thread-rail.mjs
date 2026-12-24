// The thread's reading rail, measured in the page (owner, waves/active #30693: "I think will be better if thinking was
// aligned with other actions"). The transcript's lines ("Ran a step", "Compacted", the live end), the Desk's band
// ("Thinking", what ran, Done), the foot's lines ("1 in the background", "Queued 2") and the composer all start on one
// left edge; the band, the foot's hairlines and the composer share both edges. For desk-band-status.test.mjs.

/** Where each of them stands now, in CSS pixels; `null` for what is not drawn. */
export const RAIL = `(() => {
  const th = document.querySelector('section.th') ?? document.querySelector('.th');
  const box = (e) => { if (!e || !e.getClientRects().length) return null; const r = e.getBoundingClientRect(); return { l: Math.round(r.left * 10) / 10, r: Math.round(r.right * 10) / 10 }; };
  const pad = (e) => parseFloat(getComputedStyle(e).paddingLeft) || 0;
  const msgs = th?.querySelector(':scope > .msgs');
  const m = msgs?.getBoundingClientRect();
  const rail = msgs ? Math.round((m.left + msgs.clientLeft + pad(msgs)) * 10) / 10 : null;
  // The transcript's own lines in sight, where their words or chevrons start.
  const inSight = (e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.bottom > m.top && r.top < m.bottom; };
  const lines = msgs ? [...msgs.querySelectorAll('.fold, .tnote, .act-b, .live.in')].filter(inSight).map((e) => ({ k: e.className.split(' ').slice(0, 2).join('.'), t: e.textContent.replace(/\\s+/g, ' ').trim().slice(0, 32), l: Math.round((e.getBoundingClientRect().left + pad(e)) * 10) / 10 })) : [];
  const band = th?.querySelector(':scope > .desk > .desk-band');
  const st = band?.querySelector('.desk-st');
  const own = band?.querySelector('.desk-own');
  const head = (sel) => { const h = th?.querySelector(sel); const first = h?.firstElementChild; return h ? { ...box(h), first: first ? box(first).l : null, text: h.textContent.replace(/\\s+/g, ' ').trim() } : null; };
  return {
    phone: !!document.querySelector('.app.phn'),
    rail,
    lines,
    band: box(band),
    st: st ? { l: Math.round((st.getBoundingClientRect().left + pad(st)) * 10) / 10, text: st.textContent.trim() } : null,
    own: box(own),
    dn: !!band?.querySelector('.desk-dn'),
    tray: box(th?.querySelector(':scope > .th-foot > .tray')),
    trayH: head(':scope > .th-foot > .tray .tray-h'),
    qnext: box(th?.querySelector(':scope > .th-foot > .th-qnext')),
    qnextH: head(':scope > .th-foot > .th-qnext .th-qnext-h'),
    comp: box(th?.querySelector(':scope > .cmp .comp')),
  };
})()`;

/** Within a pixel (subpixel layout and rounding). */
const near = (a, b) => a != null && b != null && Math.abs(a - b) <= 1;

/** What is off the rail, in words; empty when every drawn part is on it. `need` names the parts that must be drawn. */
export function railFaults(g, need = []) {
  const bad = [];
  for (const k of need) if (!g[k]) bad.push(`${k} is not drawn`);
  if (g.rail == null) return [...bad, "no transcript"];
  if (g.comp && !near(g.comp.l, g.rail)) bad.push(`composer starts at ${g.comp.l}, the rail at ${g.rail}`);
  const on = g.lines.filter((x) => near(x.l, g.rail));
  if (g.lines.length && !on.length) bad.push(`no transcript line in sight starts on the rail (${g.rail}): ${JSON.stringify(g.lines)}`);
  if (g.band && g.comp) {
    if (!near(g.band.l, g.comp.l)) bad.push(`band starts at ${g.band.l}, the composer at ${g.comp.l}`);
    if (!near(g.band.r, g.comp.r)) bad.push(`band ends at ${g.band.r}, the composer at ${g.comp.r}`);
  }
  // Beside the owner on a narrow pane its words make room for the pal; the pal itself stands just inside the band.
  if (g.st && !g.own && !near(g.st.l, g.rail)) bad.push(`"${g.st.text}" starts at ${g.st.l}, the rail at ${g.rail}`);
  if (g.own && g.band && !(g.own.l >= g.band.l && g.own.l <= g.band.l + 4)) bad.push(`the owner stands at ${g.own.l}, outside the band's start ${g.band.l}`);
  for (const [k, h] of [["tray", "trayH"], ["qnext", "qnextH"]]) {
    if (!g[k]) continue;
    if (g.comp && !near(g[k].l, g.comp.l)) bad.push(`${k} hairline starts at ${g[k].l}, the composer at ${g.comp.l}`);
    if (g.comp && !near(g[k].r, g.comp.r)) bad.push(`${k} hairline ends at ${g[k].r}, the composer at ${g.comp.r}`);
    if (g[h] && !near(g[h].first, g.rail)) bad.push(`"${g[h].text}" starts at ${g[h].first}, the rail at ${g.rail}`);
  }
  return bad;
}
