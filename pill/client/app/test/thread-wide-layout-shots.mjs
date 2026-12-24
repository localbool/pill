// Pictures of the thread's full-width head and its 768px reading column (waves/active #45964, #52462), drawn by the real app
// against a real hub (demo/run.mjs), for the 4-layer UI gate's layer 3 and the owner's sign-off. A thread with a long
// prompt of the member's and the agent's markdown answer (a heading, a list, code and a table), on:
//   desktop-1440x900 (Dark, Light), desktop-1920x1080 (Dark), ipad-land-1376x1032-coarse with the sidebar out (Dark,
//   Light), tablet-834x1194-coarse (Dark, Light), phone-390x844-coarse (Dark, Light), and on the desktop at 1440 the
//   split pane and a computer use preview's enlarged view (Dark). And the other heads the change reaches (#45964 Review
//   1 P2-2): Home's Threads (desktop-1440x900 Dark and Light, ipad-land-1376x1032-coarse Dark), a sub-agent's run
//   (desktop-1440x900 Dark) and the lineage beside the pane (desktop-1440x900 Dark: the head's hairline ends at it).
//   And an earlier turn whose answer is wrapped prose (two paragraphs, a list and code; seeded through the demo's
//   `/__demo/say`, the fixtures left as they are), framed on desktop-1440x900 and ipad-land-1376x1032-coarse (Dark,
//   Light) as `-prose`: its first paragraph runs the column's whole width over more than one line.
// Each shot is checked off the phone: the head spans the pane (the side region left out) 16px in from either edge, the
// turns and the composer keep to one column at most 768 wide with at least 16px each side, nothing scrolls sideways;
// on the phone, the head and the column stay as they were (no 16px inline padding moved onto the head). Off the phone
// the wide words reach the turns alone: probes of an Ask in the turns, an Ask in an agent's turn, a Deliverable read in
// the pane and the lineage keep their 68ch, while a turn's own prose runs free; every bubble keeps board9a's 560.
// Each miss is a FAIL line and in manifest.json `fails`; the run exits 1.
//
//   CHROME=… node test/thread-wide-layout-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { newThread, told } from "./deliverables-inline-seed.mjs";
import { PNG_BASE64 } from "./thread-ergonomics-shots.mjs";

process.env.PILL_STAND_IN_CUA = "1";
const { openApp } = await import("./browser.mjs");

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "thread-wide-layout-shots");
mkdirSync(out, { recursive: true });

// The words the demo answers with a turn told in the action language, a sub-agent's run among it (demo/seed.mjs).
const ACTION_LANGUAGE_ASK = "show me the action language";

const LONG_PROMPT =
  "The gateway logs the load balancer's address for every request instead of the caller's, so the abuse report " +
  "from this morning points at our own edge. Trust the forwarded address from the edge's range only, keep anyone " +
  "outside it from faking one, and show me what the request log says before and after for the health check and the " +
  "orders endpoint. Keep the change to the gateway's own settings; nothing in the services behind it.";

// A turn before the long prompt's whose answer is prose that wraps across the 768 column (the Opus 5.6 polish round).
const PROSE_PROMPT =
  "Before this ships, walk me through what changes for the people reading the request log: what the on-call engineer " +
  "sees during an incident, what the abuse desk can now trust, and anything in the dashboards that will look different " +
  "the morning after the gateway restarts.";
const PROSE_ANSWER =
  "Before the change, every line in the request log named the load balancer, so an incident looked like a single busy " +
  "client hammering the gateway from inside our own network. On-call had to cross-reference the edge's access log by " +
  "timestamp to find the real caller, which took minutes when it worked and failed outright under load.\n\n" +
  "After the gateway restarts, each line names the caller the edge saw, and only the edge may say who that is. A " +
  "request that arrives with its own forwarded header from anywhere else is logged with its socket address instead, " +
  "so the abuse desk can act on an address without first proving it was not forged.\n\n" +
  "### What will look different\n\n" +
  "- **Top talkers** splits into the real callers instead of one internal address\n" +
  "- **Error rate by client** gains thousands of rows on the first morning; the totals do not move\n" +
  "- alerts keyed on `10.20.4.7` stop firing and need a range instead\n\n" +
  "```text\n83.110.12.9 - GET /orders 200 41ms edge=10.20.4.7\n```";

const VIEWS = [
  { name: "desktop-1440x900", width: 1440, height: 900, coarse: false, dsf: 1, modes: ["dark", "light"], rail: true, prose: true, wrap: true },
  { name: "desktop-1920x1080", width: 1920, height: 1080, coarse: false, dsf: 1, modes: ["dark"], rail: true, prose: true },
  { name: "ipad-land-1376x1032-coarse", width: 1376, height: 1032, coarse: true, dsf: 2, modes: ["dark", "light"], rail: true, prose: true, wrap: true },
  { name: "tablet-834x1194-coarse", width: 834, height: 1194, coarse: true, dsf: 2, modes: ["dark", "light"], prose: true },
  { name: "phone-390x844-coarse", width: 390, height: 844, coarse: true, dsf: 2, modes: ["dark", "light"], phone: true },
];

/** The page's facts each shot is checked against. */
const FACTS = `(() => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return b.width ? { left: +b.left.toFixed(1), right: +b.right.toFixed(1), width: +b.width.toFixed(1) } : null; };
  const pane = document.querySelector('.app.r27>.th.pane[data-split-role=primary]') ?? document.querySelector('.app.r27>.th.pane');
  if (!pane) return null;
  const ps = getComputedStyle(pane), pb = pane.getBoundingClientRect();
  const thh = pane.querySelector(':scope>.thh'), hs = thh && getComputedStyle(thh);
  const msgs = pane.querySelector(':scope>.msgs'), ms = msgs && getComputedStyle(msgs);
  const mb = msgs?.getBoundingClientRect();
  const col = msgs ? { left: +(mb.left + msgs.clientLeft + parseFloat(ms.paddingLeft)).toFixed(1), right: +(mb.left + msgs.clientLeft + msgs.clientWidth - parseFloat(ms.paddingRight)).toFixed(1) } : null;
  if (col) col.width = +(col.right - col.left).toFixed(1);
  const me = [...pane.querySelectorAll('.msgs .me')].filter((e) => e.getClientRects().length).map((e) => r(e));
  // The turns' own prose, as the rule names it (markdown is \`.ag>.txb>.pz-w>p\`; a plain line \`.ag>p\`, a note \`.ag>.tnote\`).
  const prose = [...pane.querySelectorAll(':scope>.msgs>.ag>:is(p,.tnote), :scope>.msgs>.ag>.txb>.pz-w>p')].filter((e) => e.getClientRects().length).map((e) => getComputedStyle(e).maxWidth);
  // Probes, put in and taken out in one task (never painted): what the wide rules must reach, and what they must not.
  const probe = (host, path) => {
    if (!host) return null;
    const els = path.map(([tag, cls]) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; });
    els.reduce((a, b) => (a.appendChild(b), b));
    if (els.at(-1).tagName === 'P') els.at(-1).textContent = 'probe';
    host.appendChild(els[0]);
    const v = getComputedStyle(els.at(-1)).maxWidth;
    els[0].remove();
    return v;
  };
  const probes = msgs ? {
    turnProse: probe(msgs, [['article', 'ag'], ['div', 'txb'], ['div', 'pz-w'], ['p']]),
    turnBubble: probe(msgs, [['article', 'me']]),
    askProse: probe(msgs, [['div', 'th-ask'], ['div', 'ask'], ['div', 'pz-w'], ['p']]),
    askBubble: probe(msgs, [['div', 'th-ask'], ['div', 'ask'], ['article', 'me']]),
    agAskProse: probe(msgs, [['article', 'ag'], ['div', 'ask'], ['div', 'pz-w'], ['p']]),
    dlpProse: probe(pane, [['div', 'dlp'], ['div', 'dla-md-body'], ['div', 'pz-w'], ['p']]),
    lnpProse: probe(pane, [['div', 'lnp'], ['div', 'pz-w'], ['p']]),
  } : null;
  const lnp = pane.querySelector(':scope>.lnp');
  return {
    vw: document.documentElement.clientWidth,
    phone: !!document.querySelector('.app.r27.phn'),
    sidebar: !document.querySelector('.scr.app')?.classList.contains('sb-off'),
    pane: { left: +pb.left.toFixed(1), right: +pb.right.toFixed(1), inLeft: +(pb.left + pane.clientLeft + parseFloat(ps.paddingLeft)).toFixed(1), inRight: +(pb.left + pane.clientLeft + pane.clientWidth - parseFloat(ps.paddingRight)).toFixed(1) },
    thh: r(thh), thhPad: hs ? [parseFloat(hs.paddingInlineStart), parseFloat(hs.paddingInlineEnd)] : null, thhRule: hs?.borderBottomWidth ?? null,
    col, cmp: r(pane.querySelector(':scope>.cmp')),
    me, prose, probes, lnp: r(lnp),
    rail: !!pane.querySelector(':scope>.te-rail'),
    overflow: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth, pane.scrollWidth - pane.clientWidth),
  };
})()`;

/** The wrapped-prose turn's first paragraph: its lines, its width and the column's. */
const WRAPPED = `(() => {
  const p = [...document.querySelectorAll('.app.r27>.th.pane>.msgs .ag p')].find((e) => e.textContent.startsWith('Before the change'));
  if (!p) return null;
  const m = p.closest('.msgs'), ms = getComputedStyle(m);
  const lh = parseFloat(getComputedStyle(p).lineHeight) || 20, b = p.getBoundingClientRect();
  return { lines: Math.round(b.height / lh), width: +b.width.toFixed(1), col: +(m.clientWidth - parseFloat(ms.paddingLeft) - parseFloat(ms.paddingRight)).toFixed(1) };
})()`;

/** What a shot must show, by its view; a list of misses. */
function check(f, view) {
  const out = [];
  if (!f) return ["no thread pane"];
  if (f.overflow > 0) out.push(`scrolls sideways by ${f.overflow}px`);
  if (view.phone) {
    if (!f.phone) out.push("the phone's frame is not the phone's (.phn)");
    return out;
  }
  if (f.phone) out.push("a phone's frame off the phone");
  const cmpWanted = view.cmp !== false;
  if (!f.thh || !f.col || (cmpWanted && !f.cmp)) return [...out, `missing: ${J({ thh: !!f.thh, col: !!f.col, cmp: !!f.cmp })}`];
  if (Math.abs(f.thh.left - f.pane.inLeft) > 1 || Math.abs(f.thh.right - f.pane.inRight) > 1) out.push(`the head does not span the pane: ${J({ thh: f.thh, pane: f.pane })}`);
  if (!f.thhPad || f.thhPad.some((p) => Math.abs(p - 16) > 0.5)) out.push(`the head's inline padding ${J(f.thhPad)}, not 16px`);
  if (f.col.width > 768.5) out.push(`the turns' column ${f.col.width}px, over 768`);
  const room = f.pane.inRight - f.pane.inLeft;
  if (f.cmp) {
    if (f.cmp.width > 768.5) out.push(`the composer ${f.cmp.width}px, over 768`);
    if (Math.abs(f.col.left - f.cmp.left) > 1) out.push(`the turns start at ${f.col.left}, the composer at ${f.cmp.left}`);
    if (f.cmp.left - f.pane.inLeft < 15.5 || f.pane.inRight - f.cmp.right < 15.5) out.push(`the column within 16px of the pane's edge: ${J({ cmp: f.cmp, pane: f.pane })}`);
    if (room >= 800 && Math.abs(f.cmp.width - 768) > 1) out.push(`a ${room}px pane, the column ${f.cmp.width}px, not 768`);
  }
  if (f.col.left - f.pane.inLeft < 15.5 || f.pane.inRight - f.col.right < 15.5) out.push(`the turns within 16px of the pane's edge: ${J({ col: f.col, pane: f.pane })}`);
  // The turns' column less its scroller's bar (up to 10px, inside the padding box's end): 768 wherever the pane has room.
  if (room >= 800 && f.col.width < 753) out.push(`a ${room}px pane, the turns' column ${f.col.width}px, not 768`);
  if (view.prose && !f.prose.length) out.push("no agent prose on screen to measure");
  if (f.prose.some((m) => m !== "none")) out.push(`the agent's prose capped: ${J(f.prose)}`);
  if (f.me.some((b) => b.width > 560.5)) out.push(`a prompt bubble over 560px: ${J(f.me)}`);
  // The long prompt's bubble (the last) proves board9a's 560 cap holds where the column has the room (no wide override).
  if (view.prose && view.width >= 1440 && !(Math.abs((f.me.at(-1)?.width ?? 0) - 560) <= 1)) out.push(`the long prompt's bubble ${f.me.at(-1)?.width}px, not 560`);
  // The wide prose stays the turns' own: an Ask (in the turns or an agent's turn), a Deliverable and the lineage keep
  // their caps; the probe of a turn's own prose takes none. Every bubble, a turn's or an Ask's, keeps board9a's 560.
  const p = f.probes;
  if (!p) out.push("no probes");
  else {
    if (p.turnProse !== "none") out.push(`a turn's prose probe ${p.turnProse}, not none`);
    if (!/560px/.test(p.turnBubble ?? "")) out.push(`a turn's bubble probe ${p.turnBubble}, not min(88%, 560px)`);
    for (const k of ["askProse", "agAskProse", "dlpProse", "lnpProse"]) if (!p[k] || p[k] === "none") out.push(`${k} ${p[k]}: the wide prose reached past the turns`);
    if (!p.askBubble || /760px/.test(p.askBubble) || p.askBubble === "none") out.push(`askBubble ${p.askBubble}: a wide bubble reached an Ask`);
  }
  if (view.rail && !f.rail) out.push("no Turn Scrubber rail in the end gutter");
  return out;
}

const app = await openApp({ width: 1440, height: 900, hover: true, scale: 2 });
const manifest = [];
const fails = [];
try {
  await app.listen?.();
  const project = app.world.projects[0];
  const thread = await newThread(app.hub, project, `Gateway caller address ${Date.now().toString(36)}`);
  await told(app.hub, thread, "Check why the abuse report points at our own edge.");
  // The wrapped-prose turn, said as a node says it (the demo's fixtures untouched), before the long prompt's.
  const member = await app.until(`__pill.the().status?.member ?? false`, 15_000);
  const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", body: J({ thread, entries: [{ kind: "message", from: { kind: "member", member }, text: PROSE_PROMPT }, { kind: "text", text: PROSE_ANSWER }] }) }).then((r) => r.json());
  if (!said?.ok) throw new Error(`the wrapped-prose turn was not said: ${J(said)}`);
  await sleep(1_500);
  // The long prompt last: its bubble and the agent's markdown answer under it are what each shot frames.
  await told(app.hub, thread, LONG_PROMPT);
  const other = app.world.threads.find((t) => t !== thread) ?? null;
  console.log(`seeded ${J({ project, thread, other })}`);

  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col, .app.r27')", 30_000);
    await sleep(300);
  };
  // `nth`: which prompt from the end frames the shot (1, the long prompt; 2, the wrapped-prose turn's).
  const openThread = async (nth = 1) => {
    await app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } }), true)`);
    await app.until(`location.hash.includes(${J(thread)}) && !!document.querySelector('.th .msgs > article.ag') && !!document.querySelector('.app.r27>.th.pane .thh')`, 30_000);
    await sleep(1_200);
    await app.run(`(document.activeElement?.blur?.(), (() => { const m = document.querySelector('.app.r27>.th.pane>.msgs'); if (m) m.scrollTop = m.scrollHeight; })(), true)`);
    await sleep(400);
    // The last prompt's bubble at the top of the turns, a beat under the head, its answer below it.
    await app.run(`(() => { const m = document.querySelector('.app.r27>.th.pane>.msgs'); const b = [...(m?.querySelectorAll('.me') ?? [])].at(-${nth}); if (!m || !b) return false; m.scrollTop += b.getBoundingClientRect().top - m.getBoundingClientRect().top - 16; return true; })()`);
    await sleep(600);
  };
  const setView = async (view) => {
    await app.send("Emulation.setDeviceMetricsOverride", { width: view.width, height: view.height, deviceScaleFactor: 0, mobile: !!view.phone });
    await app.send("Emulation.setTouchEmulationEnabled", view.coarse ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    const media = view.coarse ? [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] : [];
    await app.send("Emulation.setEmulatedMedia", { features: media });
  };
  const shoot = async (name, view, mode, scene, extra = []) => {
    const file = `${name}-${mode}${scene ? `-${scene}` : ""}.png`;
    const f = await app.run(FACTS).catch((e) => ({ error: e.message }));
    const failed = [...check(f, view), ...extra];
    await app.shot(join(out, file));
    for (const m of failed) {
      fails.push(`${file}: ${m}`);
      console.log(`FAIL ${file}: ${m}`);
    }
    manifest.push({ file, view: view.name, mode, scene: scene ?? "thread", facts: f, fails: failed });
    console.log(`${file}: ${failed.length ? "FAIL" : "ok"} ${J({ thh: f?.thh, pad: f?.thhPad, col: f?.col?.width, cmp: f?.cmp?.width, rail: f?.rail, sidebar: f?.sidebar })}`);
  };

  for (const view of VIEWS) {
    await setView(view);
    for (const mode of view.modes) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), localStorage.removeItem("pill.sidebar.collapsed.v1"), true)`);
      await reload();
      await openThread();
      await shoot(view.name, view, mode);
      if (view.wrap) {
        await openThread(2);
        const w = await app.run(WRAPPED);
        const extra = !w ? ["no wrapped-prose paragraph in the turns"] : [...(w.lines < 2 ? [`the first paragraph is ${w.lines} line(s), not wrapped`] : []), ...(w.col && w.width < w.col - 1 ? [`the first paragraph ${w.width}px of the ${w.col}px column`] : [])];
        console.log(`wrapped ${J(w)}`);
        await shoot(view.name, view, mode, "prose", extra);
      }
    }
  }

  // The desktop at 1440, Dark: the split pane (its bar on the head's 16px edge), then a computer use preview enlarged.
  const desk = VIEWS[0];
  await setView(desk);
  await app.run(`(localStorage.setItem("pill.theme", "dark"), true)`);
  await reload();
  await openThread();
  if (other) {
    try {
      const op = await app.run(`__pill.the().row('thread', ${J(other)})?.project ?? null`);
      await app.run(`__pill.split.open(${J(other)}, ${J(op)})`);
      await app.until(`!!document.querySelector('.app.r27>.th.pane[data-split-role=secondary] .thh')`, 20_000);
      await app.run(`document.querySelector('.app.r27>.th.pane[data-split-role=primary]')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
      await app.run(`(document.activeElement?.blur?.(), true)`);
      await sleep(900);
      const bar = await app.run(`(() => { const p = document.querySelector('.app.r27>.th.pane[data-split-role=secondary]'); const b = p?.querySelector('.sp-bar'); const sw = b?.querySelector('.sp-sw'); if (!b || !sw) return null; const pr = p.getBoundingClientRect(), br = b.getBoundingClientRect(), s = sw.getBoundingClientRect(); return { pad: parseFloat(getComputedStyle(b).paddingInlineStart), swStart: +(s.left - pr.left).toFixed(1), barW: br.width }; })()`);
      const extra = !bar ? ["no split-pane bar with its switcher"] : bar.swStart < 7.5 ? [`the switcher ${bar.swStart}px from the pane's edge, under 8`] : [];
      console.log(`split bar ${J(bar)}`);
      await shoot("desktop-1440x900", { ...desk, rail: false, prose: false }, "dark", "split", extra);
      await app.run(`(__pill.split.close(), true)`);
      await sleep(500);
    } catch (e) {
      fails.push(`split: ${String(e.message).slice(0, 200)}`);
      console.log(`FAIL split: ${e.message}`);
    }
  } else fails.push("split: no second thread seeded");

  try {
    await openThread();
    const r = await fetch(`http://127.0.0.1:${app.port}/__demo/cua-hold`, { method: "POST", body: J({ thread, png_base64: PNG_BASE64, width: 960, height: 600, every_ms: 500 }) });
    const o = await r.json().catch(() => ({}));
    if (!o.ok) throw new Error(`cua hold refused: ${J(o).slice(0, 200)}`);
    await app.until(`!!document.querySelector('.th.pane .cua-pv .cua-open')`, 30_000);
    await app.until(`!!document.querySelector('.th.pane .cua-pv img')`, 15_000).catch(() => {});
    await app.run(`(document.querySelector('.th.pane .cua-pv .cua-open').click(), true)`);
    await app.until(`!!document.querySelector('.th.pane .cua-big[style]')`, 10_000);
    await sleep(800);
    const hd = await app.run(`(() => { const h = document.querySelector('.th.pane .cua-big>.cua-hd')?.getBoundingClientRect(); const c = document.querySelector('.th.pane>.cmp')?.getBoundingClientRect(); return h && c ? { hd: [+h.left.toFixed(1), +h.right.toFixed(1), +h.width.toFixed(1)], cmp: [+c.left.toFixed(1), +c.right.toFixed(1)] } : null; })()`);
    const extra = !hd ? ["no enlarged view's head"] : hd.hd[2] > 768.5 || Math.abs(hd.hd[0] - hd.cmp[0]) > 1 || Math.abs(hd.hd[1] - hd.cmp[1]) > 1 ? [`the enlarged view's head off the column: ${J(hd)}`] : [];
    console.log(`cua head ${J(hd)}`);
    await shoot("desktop-1440x900", { ...desk, rail: false, prose: false }, "dark", "cua-expanded", extra);
    await app.run(`(document.querySelector('.th.pane .cua-big-x')?.click(), true)`);
    await fetch(`http://127.0.0.1:${app.port}/__demo/cua-hold`, { method: "POST", body: "{}" }).catch(() => {});
  } catch (e) {
    fails.push(`cua-expanded: ${String(e.message).slice(0, 200)}`);
    console.log(`FAIL cua-expanded: ${e.message}`);
  }

  // The lineage beside the pane: the head's hairline ends where the panel starts (the pane's end padding, `--th-pe`).
  try {
    await openThread();
    await app.run(`(document.querySelector('.app.r27>.th.pane>.thh .lnc')?.click(), true)`);
    await app.until(`!!document.querySelector('.app.r27>.th.pane[data-lin="beside"]>.lnp')`, 10_000);
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await sleep(800);
    const f = await app.run(FACTS);
    const extra = !f?.lnp || !f?.thh ? ["no lineage panel or head"] : [];
    if (f?.lnp && f?.thh && Math.abs(f.thh.right - f.lnp.left) > 1) extra.push(`the head's hairline ends at ${f.thh.right}, the lineage starts at ${f.lnp.left}`);
    if (f?.thhRule && parseFloat(f.thhRule) <= 0) extra.push(`the head has no hairline (${f.thhRule})`);
    console.log(`lineage ${J({ thh: f?.thh, lnp: f?.lnp, rule: f?.thhRule })}`);
    await shoot("desktop-1440x900", { ...desk, rail: false }, "dark", "lineage-beside", extra);
    await app.run(`(document.querySelector('.app.r27>.th.pane>.thh .lnc')?.click(), true)`);
    await sleep(500);
  } catch (e) {
    fails.push(`lineage-beside: ${String(e.message).slice(0, 200)}`);
    console.log(`FAIL lineage-beside: ${e.message}`);
  }

  // A sub-agent's run (the demo's action language turn, run `run_al1`): its own head (`.thh.th-run`) spans the pane.
  try {
    const runThread = await newThread(app.hub, project, `Action language run ${Date.now().toString(36)}`);
    await told(app.hub, runThread, ACTION_LANGUAGE_ASK);
    await app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(runThread)}, run: "run_al1" } }), true)`);
    await app.until(`!!document.querySelector('.app.r27>.th.pane>.thh.th-run') && !!document.querySelector('.app.r27>.th.pane>.msgs.th-run-flow')`, 20_000);
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await sleep(900);
    await shoot("desktop-1440x900", { ...desk, rail: false, cmp: false, prose: false }, "dark", "run");
  } catch (e) {
    fails.push(`run: ${String(e.message).slice(0, 200)}`);
    console.log(`FAIL run: ${e.message}`);
  }

  // Home's Threads (`.th.pane.home-th`): its head across the pane, New thread on its end gutter, the list on the column.
  const homeAt = async (view, mode) => {
    await setView(view);
    await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), localStorage.removeItem("pill.sidebar.collapsed.v1"), true)`);
    await reload();
    await app.run(`(__pill.go({ project: null, screen: { kind: "none" } }), true)`);
    await app.until(`!!document.querySelector('.app.r27>.th.pane.home-th>.thh') && !!document.querySelector('.app.r27>.th.pane.home-th>.msgs.home-msgs')`, 20_000);
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await sleep(900);
    await shoot(view.name, { ...view, rail: false, cmp: false, prose: false }, mode, "home");
  };
  for (const [view, mode] of [[desk, "dark"], [desk, "light"], [VIEWS[2], "dark"]]) {
    try {
      await homeAt(view, mode);
    } catch (e) {
      fails.push(`home ${view.name} ${mode}: ${String(e.message).slice(0, 200)}`);
      console.log(`FAIL home ${view.name} ${mode}: ${e.message}`);
    }
  }

  const errors = (app.said ?? []).filter((x) => x.level === "error").map((x) => x.text.slice(0, 300));
  writeFileSync(join(out, "manifest.json"), J({ thread, shots: manifest, fails, errors: errors.slice(0, 20) }, null, 2));
  console.log(`shots ${manifest.length}, fails ${fails.length}, page errors ${errors.length}`);
} finally {
  await app.close();
}
process.exit(fails.length ? 1 : 0);
