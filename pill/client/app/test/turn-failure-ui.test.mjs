// A failed turn in a real headless Chrome against a real hub (Thread.tsx: AgentTurn, design/thread-tools.css .tfail): a
// turn that failed before it said anything is never a blank gap under its header; one that said something first keeps
// it and says it failed after it; one whose end gave no reason says so plainly; a long JSON error is a line with the
// whole behind Details, wrapped inside its own box. Loaded with the thread's history, nothing is announced; a turn that
// runs and then fails, and one that begins and fails in one push, are announced once (by the app's announcer, at once;
// the notice holds no live region, so the pane goes inert whole behind a modal); opened again, the thread is history
// and silent. In Dark and Light, at 1440, 834 and 390: no console errors, nothing wider than the turn or the screen, no
// orange, no solid status dots, the fault mark in the fault colour, the Details box on its own surface, and the notice
// starting on the turn's own edge.

import { test } from "node:test";
import assert from "node:assert/strict";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const shoot = async (app, name) => process.env.PILL_SHOTS && (await app.shot(`${process.env.PILL_SHOTS}/turn-failure-${name}.png`));

/**
 * Pieces a stand-in node does not write (a failed turn's end with its error), laid into a thread's window in the page
 * (`__inject`), and `__poke(thread)`, which hands a thread's watchers its window again with what was injected since:
 * pieces arriving live.
 */
const INJECT = `(() => {
  const p = __pill.the();
  const inject = (window.__inject = {}), watchers = (window.__watchers = {});
  const add = (w) => (w && inject[w.thread] ? { ...w, pieces: [...w.pieces, ...inject[w.thread]] } : w);
  const thread = p.thread.bind(p); p.thread = (t) => add(thread(t));
  const watchThread = p.watchThread.bind(p);
  p.watchThread = (t, fn, l) => {
    const again = () => { const w = thread(t); if (w) fn(add(w)); };
    (watchers[t] ??= new Set()).add(again);
    const w = watchThread(t, (x) => fn(add(x)), l);
    const stop = w.stop;
    w.stop = () => { watchers[t]?.delete(again); stop(); };
    return w;
  };
  window.__poke = (t) => { for (const f of watchers[t] ?? []) f(); return true; };
  return true;
})()`;

const GATEWAY = {
  type: "error",
  error: {
    type: "no_room",
    message: "No capacity on the gateway right now",
    detail: { retry_after_ms: 30000, pool: "claude-opus-5-5", tried: ["acct-a", "acct-b", "acct-c"], hint: "a".repeat(220) },
  },
};

/** The page's floors for every failure notice: overflow, orange, solid dots, the fault colour, and the start edge. */
const FLOORS = `(() => {
  const out = { overflow: [], orange: [], dots: [], fault: [], edge: [], surface: [] };
  const vw = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > vw + 1) out.overflow.push('document ' + document.documentElement.scrollWidth + '>' + vw);
  const rgb = (c) => (c.match(/rgba?\\(([^)]+)\\)/)?.[1] ?? '').split(',').map((x) => parseFloat(x));
  const orange = (c) => {
    const [r, g, b, a = 1] = rgb(c);
    if (r === undefined || isNaN(r) || a < 0.2) return false;
    const mx = Math.max(r, g, b) / 255, mn = Math.min(r, g, b) / 255, l = (mx + mn) / 2, d = mx - mn;
    if (d < 0.15) return false;
    const s = d / (1 - Math.abs(2 * l - 1));
    let h = mx === r / 255 ? ((g - b) / 255 / d) % 6 : mx === g / 255 ? (b - r) / 255 / d + 2 : (r - g) / 255 / d + 4;
    h = (h * 60 + 360) % 360;
    return h >= 18 && h <= 45 && s > 0.45 && l > 0.25 && l < 0.85;
  };
  for (const n of document.querySelectorAll('.tfail')) {
    const turn = n.closest('article.ag').getBoundingClientRect();
    const nr = n.getBoundingClientRect();
    if (n.scrollWidth > n.clientWidth + 1) out.overflow.push('tfail scrolls ' + n.scrollWidth + '>' + n.clientWidth);
    for (const el of [n, ...n.querySelectorAll('*')]) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.right > turn.right + 1 || r.right > vw + 1) out.overflow.push((el.className?.baseVal ?? el.className ?? el.tagName) + ' ' + Math.round(r.right) + '>' + Math.round(Math.min(turn.right, vw)));
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'hidden' && el.tagName !== 'svg') out.overflow.push(el.tagName + '.' + el.className + ' scrolls sideways');
      const s = getComputedStyle(el);
      for (const c of [s.color, s.backgroundColor, s.borderTopColor, s.fill === 'none' ? '' : s.fill, s.stroke]) if (c && orange(c)) out.orange.push(el.tagName + '.' + (el.className?.baseVal ?? el.className) + ' ' + c);
      if (r.width <= 12 && r.height <= 12 && parseFloat(s.borderTopLeftRadius) >= r.width / 2 - 0.5 && s.backgroundColor !== 'rgba(0, 0, 0, 0)') out.dots.push(el.tagName + '.' + el.className);
    }
    const mark = n.querySelector(':scope > .ic');
    const fault = getComputedStyle(n).getPropertyValue('--fault').trim();
    const probe = document.createElement('span');
    probe.style.color = fault;
    document.body.append(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    if (!mark || getComputedStyle(mark).color !== want) out.fault.push((mark ? getComputedStyle(mark).color : 'no mark') + ' != ' + want);
    // The notice starts where the turn's other blocks do (its words), never hanging out past them.
    const words = n.closest('article.ag').querySelector(':scope > .txb');
    if (words && Math.abs(words.getBoundingClientRect().left - nr.left) > 1) out.edge.push('tfail at ' + Math.round(nr.left) + ', words at ' + Math.round(words.getBoundingClientRect().left));
    // Its summary starts on the line's own edge above it.
    const sum = n.querySelector('.tfail-d>summary'), head = n.querySelector('.tfail-b>b');
    if (sum && Math.abs(sum.getBoundingClientRect().left - head.getBoundingClientRect().left) > 1) out.edge.push('summary at ' + Math.round(sum.getBoundingClientRect().left) + ', line at ' + Math.round(head.getBoundingClientRect().left));
    // The Details box has a surface of its own, never the transcript's ground under it.
    const box = n.querySelector('.tfail-o');
    if (box) {
      const want = (v) => { const p = document.createElement('span'); p.style.backgroundColor = getComputedStyle(n).getPropertyValue(v).trim(); n.append(p); const c = getComputedStyle(p).backgroundColor; p.remove(); return c; };
      const bg = getComputedStyle(box).backgroundColor;
      if (bg !== want('--panel') || bg === want('--ground')) out.surface.push('tfail-o ' + bg + ', panel ' + want('--panel') + ', ground ' + want('--ground'));
    }
  }
  return out;
})()`;

const NOTICES = `[...document.querySelectorAll('.tfail')].map((n) => ({
  head: n.querySelector('.tfail-b>b')?.textContent ?? '',
  reason: n.querySelector('.tfail-b>p')?.textContent ?? '',
  details: !!n.querySelector('.tfail-d'),
  role: n.getAttribute('role'),
  blocks: [...n.closest('article.ag').children].filter((c) => !c.matches('.hd, .tfail')).length,
  last: n.closest('article.ag').lastElementChild === n,
}))`;

for (const [width, height] of [[1440, 900], [834, 1194], [390, 844]]) {
  test(`failed turns at ${width}: never blank, a plain line, the whole error behind Details, Dark and Light`, async (t) => {
    const { openApp } = await import("./browser.mjs");
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await app.listen();
      await app.run(INJECT);
      const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Failed turns", harness: "claude-code" }).answer`);
      assert.equal(made.ok, true, J(made));
      const id = made.output.row.id;
      const at = Date.now() - 10 * 60_000;
      const member = { kind: "member", member: "mem" };
      const msg = (seq, text) => ({ seq, at: at + seq - 900000, block: seq, entry: { kind: "message", text, from: member, mentions: [] } });
      const start = (seq) => ({ seq, at: at + seq - 900000, block: seq, turn: { mark: "started", harness: "claude-code", model: "claude-opus-5-5" } });
      const end = (seq, mark) => ({ seq, at: at + seq - 900000, block: seq, turn: { mark: "ended", ...mark } });
      const words = (seq, text) => ({ seq, at: at + seq - 900000, block: seq, entry: { kind: "text", text } });
      const pieces = [
        msg(900001, "Plan the launch"),
        start(900002),
        end(900003, { outcome: "failed", how: "failed", error: `API Error: 503 ${J(GATEWAY)}\nrequest thr_01M9A0D344T9HCN8G6CY4PVDRA` }),
        msg(900004, "Try again"),
        start(900005),
        words(900006, "Here is half of the plan before the model stopped."),
        end(900007, { outcome: "failed" }),
        msg(900008, "Once more"),
        start(900009),
        end(900010, { outcome: "failed", error: "The model is overloaded. Try again soon." }),
      ];
      await app.run(`(window.__inject[${J(id)}] = ${J(pieces)}, true)`);
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
      await app.until(`document.querySelectorAll('.tfail').length === 3`, 20_000);

      step("each failed turn says it failed, where its words would be: never a blank gap, never announced from history");
      const notices = await app.run(NOTICES);
      assert.deepEqual(notices, [
        { head: "Turn failed", reason: "API Error: 503: No capacity on the gateway right now", details: true, role: null, blocks: 0, last: true },
        { head: "Turn failed before it finished", reason: "", details: false, role: null, blocks: 1, last: true },
        { head: "Turn failed", reason: "The model is overloaded. Try again soon.", details: false, role: null, blocks: 0, last: true },
      ]);
      assert.equal(await app.run(`[...document.querySelectorAll('.tfail-b')].some((b) => /thr_|[0-9A-HJKMNP-TV-Z]{26}/.test(b.querySelector(':scope > b').textContent + (b.querySelector(':scope > p')?.textContent ?? '')))`), false, "no ids in the lines");

      step("Details: closed at first, opens in place to the whole error, wrapped and scrolled inside its own box");
      const d = `document.querySelector('.tfail-d')`;
      assert.equal(await app.run(`${d}.open`), false);
      assert.equal(await app.run(`${d}.querySelector('summary').textContent`), "Error details");
      // Named by what failed: each failed turn's disclosure is told apart by ear, its visible words first.
      assert.equal(await app.run(`${d}.querySelector('summary').getAttribute('aria-label')`), "Error details: API Error: 503: No capacity on the gateway right now");
      await app.run(`${d}.querySelector('summary').click()`);
      await app.until(`${d}.open`);
      const pre = await app.run(`(() => { const o = ${d}.querySelector('.tfail-o'); const s = getComputedStyle(o); return { text: o.textContent, ws: s.whiteSpace, wrap: s.overflowWrap, sideways: o.scrollWidth > o.clientWidth + 1 }; })()`);
      assert.ok(pre.text.includes('"no_room"') && pre.text.includes("thr_01M9A0D344T9HCN8G6CY4PVDRA"), "the whole error, as it came");
      assert.deepEqual([pre.ws, pre.wrap, pre.sideways], ["pre-wrap", "anywhere", false]);

      for (const mode of ["ink", "paper"]) {
        step(`${mode}: the floors`);
        await app.run(`(() => { document.querySelector('.pd')?.setAttribute('data-mode', ${J(mode)}); return true; })()`);
        await new Promise((r) => setTimeout(r, 150));
        const floors = await app.run(FLOORS);
        assert.deepEqual(floors, { overflow: [], orange: [], dots: [], fault: [], edge: [], surface: [] }, `${width} ${mode}: ${J(floors)}`);
        await app.run(`document.querySelector('.tfail').scrollIntoView({ block: 'center' })`);
        await shoot(app, `${width}-${mode}`);
      }

      if (width === 390) {
        step("a phone: Details is a 44px target");
        assert.ok((await app.run(`${d}.querySelector('summary').getBoundingClientRect().height`)) >= 43.5);
      }

      // A told notice is marked so and holds no live region: a role on one (an alert put back) reads as that role.
      const roles = `[...document.querySelectorAll('.tfail')].map((n) => n.getAttribute('role') ?? (n.hasAttribute('data-told') ? 'told' : null))`;
      // What the announcer says at once from here on, each time it is said.
      await app.run(`(() => { window.__told = []; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) window.__told.push(n.textContent); }).observe(document.querySelector('[data-announcer=urgent]'), { childList: true, subtree: true }); return true; })()`);
      const push = async (more) => {
        await app.run(`(window.__inject[${J(id)}].push(...${J(more)}), __poke(${J(id)}))`);
      };
      await app.until(`__pill.the().thread(${J(id)})?.live === true`, 20_000);

      step("a turn that runs, then fails while the reader has the thread open: announced");
      await push([msg(900011, "Go on"), start(900012), words(900013, "Working on the next part.")]);
      await app.until(`document.querySelectorAll('article.ag').length === 4 && document.querySelectorAll('.tfail').length === 3`, 20_000);
      await push([end(900014, { outcome: "failed", error: "Lost the connection to the model." })]);
      await app.until(`document.querySelectorAll('.tfail').length === 4`, 20_000);
      assert.deepEqual(await app.run(roles), [null, null, null, "told"]);
      await app.until(`window.__told.length === 1 && window.__told[0].endsWith('Lost the connection to the model.')`, 5_000).catch(async () => assert.fail(`said at once: ${J(await app.run(`window.__told`))}`));
      assert.equal(await app.run(`document.querySelectorAll('.tfail')[3].querySelector('.tfail-b>p').textContent`), "Lost the connection to the model.");

      step("a turn refused before it began, its start and end in one push: announced");
      await push([msg(900015, "And again"), start(900016), end(900017, { outcome: "failed", error: `401 ${J({ error: { message: "Sign in again to use this model." } })}` })]);
      await app.until(`document.querySelectorAll('.tfail').length === 5`, 20_000);
      assert.deepEqual(await app.run(roles), [null, null, null, "told", "told"]);
      await app.until(`window.__told.length === 2 && window.__told[1].endsWith('401: Sign in again to use this model.')`, 5_000).catch(async () => assert.fail(`said at once: ${J(await app.run(`window.__told`))}`));
      assert.equal(await app.run(`document.querySelectorAll('.tfail')[4].querySelector('.tfail-b>p').textContent`), "401: Sign in again to use this model.");
      const labels = await app.run(`[...document.querySelectorAll('.tfail-d>summary')].map((s) => s.getAttribute('aria-label'))`);
      assert.equal(new Set(labels).size, labels.length, `every disclosure named apart: ${J(labels)}`);

      step("the same window again (pushed once more): each told once, nothing announced twice");
      await app.run(`__poke(${J(id)})`);
      await new Promise((r) => setTimeout(r, 200));
      assert.equal((await app.run(roles)).filter((r) => r === "told").length, 2);
      assert.equal(await app.run(`window.__told.length`), 2, "nothing said twice");
      await app.run(`document.querySelectorAll('.tfail')[4].scrollIntoView({ block: 'center' })`);
      await shoot(app, `${width}-told`);

      step("opened again: the thread is history, and nothing is announced");
      const other = await app.run(`__pill.the().send("thread.create", { project: null, title: "Elsewhere", harness: "claude-code" }).answer`);
      assert.equal(other.ok, true, J(other));
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(other.output.row.id)} } })`);
      await app.until(`document.querySelectorAll('.tfail').length === 0`, 20_000);
      // One that fails while its thread is kept out of sight: never said there, nor as the thread comes back.
      await push([msg(900018, "Once again"), start(900019), end(900020, { outcome: "failed", error: "The model went away." })]);
      await new Promise((r) => setTimeout(r, 1_000));
      assert.equal(await app.run(`window.__told.length`), 2, "nothing said of a thread out of sight");
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
      await app.until(`document.querySelectorAll('.tfail').length === 6`, 20_000);
      // The notices are those already drawn, marked as they were told then; the new one is history.
      assert.deepEqual(await app.run(roles), [null, null, null, "told", "told", null]);
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(await app.run(`window.__told.length`), 2, "nothing said opened again");

      const errors = app.said.filter((s) => s.level === "error");
      assert.deepEqual(errors, [], `no console errors: ${J(errors)}`);
    } finally {
      await app.close();
    }
  });
}
