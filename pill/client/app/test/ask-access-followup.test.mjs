// The Ask and access request follow-up (waves/active #85276), measured on the drawn words of the running app, on a desktop
// beside the Inbox's list, an iPad on its side and upright, and a phone:
//
//   list       an access request's row names itself in the weight of an ask's row beside it
//   head       who asked, in which thread, on a request's page as on an ask's: the thread's name opens it; long names give
//              way in their order and nothing leaves the line
//   rtl        on a right-to-left page the phrase still reads "Hive in Launch prep", after the project on the page's edge;
//              a title or a role's name of another language turns nothing around it, on either page
//   refused    why an answer was not taken stands on the bar's middle, over the button, which stays where it was pressed;
//              words of several lines keep one start edge, the mark on the first
//   account    a long address goes on at its domain on a phone, never mid-word
//   card       a card's head in its thread keeps its icon and its chevron on its title's first line, however long the title
//   remote     asked from another machine: "Open GitLab" reads as a link while it is open too, on its page and in its card
//   answered   "Open GitHub" reads as a link, brighter than the facts' names
//
// With SHOTS set to a folder it draws every frame in Dark and in Light and leaves a picture of each there, for the visual
// audit and the owner's sign-off: SHOTS=/tmp/shots node --test test/ask-access-followup.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { passOn } from "./breadcrumbs-seed.mjs";
import { HUB, cmd, rows } from "./deliverables-seed.mjs";
import { holdsCalls } from "./integrations-machines.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const J = JSON.stringify;
const skip = !(process.env.CHROME && existsSync(HUB)) && "needs CHROME and a built pill-hub";
const SHOTS = process.env.SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const made = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
// A second machine that stays connected (the demo's Home server is away), to keep GitLab on.
const BOX = "Build box";
const ACCOUNT = "alexandra.konstantinidou@northfield-wholesale.example";

// A mouse first: once the page has fingers it keeps them.
const FRAMES = [
  { name: "desktop", width: 1440, height: 900, split: true },
  { name: "ipad-landscape", width: 1366, height: 1024, finger: true, split: true },
  { name: "ipad-portrait", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true, phone: true },
];
const MODES = SHOTS ? [["ink", "dark"], ["paper", "light"]] : [["ink", "dark"]];

const view = (id) => `document.querySelector(${J(`.main.akv[data-ask="${id}"]`)})`;
const row = (id) => `document.querySelector(${J(`:is(.main.akn, .main.mbi) li:is([data-ask-id="${id}"], [data-request-id="${id}"]) > button.ar`)})`;

/** The line under the title: its words without the project, where each part of it stands, and what is cut or left out. */
const HEAD = (id) => `(() => {
  const v = ${view(id)}, p = v.querySelector('.akv-m > .akv-from'), a = p.querySelector('a.ask-from-l'), t = p.querySelector('.ask-from-t'), st = v.querySelector('.akv-m > .akv-st');
  const at = (e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, mid: r.top + r.height / 2 }; };
  const said = p.cloneNode(true); said.querySelector('.akp')?.remove();
  return { says: said.textContent, href: a?.getAttribute('href') ?? null, tag: at(p.querySelector('.akp')), who: at(p.querySelector('.ask-from-w')), link: at(a), chip: st ? at(st) : null, line: at(p), over: [p, t].map((e) => e.scrollWidth - e.clientWidth), page: document.documentElement.scrollWidth - innerWidth };
})()`;

/** Why an answer was not taken, in the bar: its mark and its words, line by line, beside the bar's own middle. */
const WHY = (id, words = null) => `(() => {
  const bar = ${view(id)}.querySelector('.akb'), err = bar.querySelector('.ask-err'), span = err.querySelector('span'), was = span.textContent;
  if (${J(words)}) span.textContent = ${J(words)};
  const g = document.createRange(); g.selectNodeContents(span);
  const lines = []; for (const r of g.getClientRects()) if (r.width > 1 && !lines.some((l) => Math.abs(l.top - r.top) < 2)) lines.push(r);
  const mark = err.querySelector('.ic').getBoundingClientRect(), all = g.getBoundingClientRect(), s = getComputedStyle(bar), b = bar.getBoundingClientRect(), pri = bar.querySelector('.btn.pri').getBoundingClientRect();
  const out = { says: was, lines: lines.length, off: (Math.min(mark.left, all.left) + Math.max(mark.right, all.right)) / 2 - (b.left + parseFloat(s.paddingLeft) + b.right - parseFloat(s.paddingRight)) / 2, mark: mark.top + mark.height / 2 - (lines[0].top + lines[0].height / 2), starts: lines.map((l) => l.left), gap: lines[0].left - mark.right, past: Math.max(all.right - b.right, b.left - mark.left), over: err.getBoundingClientRect().bottom <= pri.top, clear: Math.max(pri.top - err.getBoundingClientRect().bottom, err.getBoundingClientRect().top - pri.bottom) };
  span.textContent = was;
  return out;
})()`;

/** A row's title as drawn, in either list. */
const TITLE = (id) => `(() => { const s = getComputedStyle(${row(id)}.querySelector('.l1 .pal-t')); return { weight: s.fontWeight, size: s.fontSize, line: s.lineHeight, color: s.color }; })()`;

/** Where the bar's button stands on the screen. */
const PRESSED = (id) => `(() => { const r = ${view(id)}.querySelector('.akb .btn.pri').getBoundingClientRect(); return { top: r.top, left: r.left, h: r.height }; })()`;

/** A card's head: the lines its title is on, how far its icon and its chevron are off the title's own box, what stands under it. */
const CARDHEAD = (card) => `(() => {
  const h = ${card}.querySelector('.ue-card-h'), at = (q) => { const e = h.querySelector(q), r = e?.getBoundingClientRect(); return r?.height ? r : null; }, t = at('.ue-card-t'), i = at('.ue-card-i'), c = at('.ue-chev'), two = at('.ue-card-2');
  const g = document.createRange(); g.selectNodeContents(h.querySelector('.ue-card-t'));
  const lines = new Set([...g.getClientRects()].filter((r) => r.width > 1).map((r) => Math.round(r.top))).size, mid = (r) => r.top + r.height / 2, first = t.top + parseFloat(getComputedStyle(h.querySelector('.ue-card-t')).lineHeight) / 2;
  return { lines, icon: mid(i) - first, chev: mid(c) - first, order: i.right <= t.left && t.right <= c.left, end: h.getBoundingClientRect().right - c.right, under: two ? two.top - t.bottom : null, past: h.scrollWidth - h.clientWidth };
})()`;

/** The way to Settings in `scope`: how it is drawn, beside the facts' names and values. */
const WAY = (scope) => `(() => { const v = ${scope}, b = v.querySelector('.lk.um-int-only-go'), s = getComputedStyle(b), r = b.getBoundingClientRect(), of = (q) => getComputedStyle(v.querySelector(q)).color; return { says: b.textContent.trim(), color: s.color, bright: of('.um-int-asked dd'), quiet: of('.um-int-asked dt'), under: [s.textDecorationLine, s.textUnderlineOffset, s.textDecorationThickness], h: r.height, edge: r.left - v.querySelector('.um-int-asked dt').getBoundingClientRect().left, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;

/** The account among a request's facts: its pieces, the lines each is on, and whether the second starts a line. */
const PROFILE = (scope) => `(() => {
  const dd = [...${scope}.querySelectorAll('.um-int-asked > div')].find((d) => d.querySelector('dt').textContent === 'Profile').querySelector('dd');
  const w = document.createTreeWalker(dd, NodeFilter.SHOW_TEXT), texts = []; while (w.nextNode()) if (w.currentNode.data) texts.push(w.currentNode);
  const lines = (t, a = 0, b = t.data.length) => { const g = document.createRange(); g.setStart(t, a); g.setEnd(t, b); return [...new Set([...g.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)))]; };
  const last = texts.at(-1), first = texts[0];
  // The domain's own lines may end after a hyphen alone.
  const cuts = []; for (let i = 1; i < last.data.length; i++) if (lines(last, i, i + 1)[0] !== lines(last, i - 1, i)[0]) cuts.push(last.data.slice(0, i));
  return { says: dd.textContent, wbr: dd.querySelectorAll('wbr').length, pieces: texts.map((t) => t.data), local: lines(first, first.data.indexOf(' ') + 1).length, turns: lines(last, 0, 1)[0] > lines(first, first.data.length - 1)[0], cuts, past: dd.scrollWidth - dd.clientWidth };
})()`;

test("an ask and an access request alike: the row's weight, who asked and where, right to left, a refusal, a long account, the way to Settings", { skip }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, alsoNode: `${BOX}|Ubuntu 24.04`, signal: t.signal });
  await app.listen();
  const wrong = [];
  const near = (a, b, by, what) => { if (!(Math.abs(a - b) <= by)) wrong.push(`${what}: ${a} is not ${b}`); };
  const is = (got, want, what) => { if (J(got) !== J(want)) wrong.push(`${what}: ${J(got)}, not ${J(want)}`); };
  const ok = (yes, what) => { if (!yes) wrong.push(what); };
  try {
    const { hub } = app;
    const newThread = (project, title) => made(cmd(hub, "thread.create", { project, title, harness: "claude-code" }));
    // A member's thread is the Hive's: another role's is started from one.
    const ledThread = (project, title, role, hive) => made(cmd(hub, "thread.create", { project, title, role, harness: "claude-code" }, hive));
    /** Its ask is that Hive's first: the member sees it once passed on. */
    const ledAsk = (project, title, role, hive, asks) => {
      const id = raise(ledThread(project, title, role, hive), asks);
      passOn(hub, id);
      return id;
    };
    const newProject = (name) => made(cmd(hub, "project.create", { name }));
    const studio = rows(hub, "node").find((x) => /studio/i.test(String(x.name))) ?? rows(hub, "node")[0];
    cmd(hub, "integration.connect", { integration_id: "github", default_node: studio?.id });
    cmd(hub, "integration.profile_add", { integration_id: "github", name: "Work", account_label: "octo-work", capability_tier: "standard", git: { forge: "github", clone_mode: "ssh", prs_enabled: true } });
    cmd(hub, "integration.profile_add", { integration_id: "github", name: "Personal", account_label: ACCOUNT, capability_tier: "standard" });
    // GitLab is kept on another machine than the Studio, where the asking threads run. No turn goes there.
    const box = rows(hub, "node").find((x) => x.name === BOX);
    for (const p of rows(hub, "place").filter((x) => x.name === BOX && x.state !== "off")) cmd(hub, "place.update", { place: p.id, state: "off" });
    cmd(hub, "integration.connect", { integration_id: "gitlab", default_node: box?.id });
    cmd(hub, "integration.profile_add", { integration_id: "gitlab", name: "Work", account_label: "octo-work", capability_tier: "standard" });
    assert.deepEqual(signInSeeded(HUB, hub).refused, []);
    const gitlab = rows(hub, "integration_connection").find((c) => c.integration_id === "gitlab").id;
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: holdsCalls([studio?.id, box?.id].filter(Boolean)) });
    const work = rows(hub, "integration_profile").find((p) => p.integration_id === "github" && p.name === "Work").id;
    const raise = (thread, title) => {
      cmd(hub, "ask.raise", { title, context: "The build is ready and the notes are written. What is left is the day.", parts: [{ id: "q", kind: "choice", question: "Which day do we ship?", options: [{ id: "thu", label: "Thursday", consequence: "Ship Thursday morning after QA sign-off." }, { id: "mon", label: "Monday", consequence: "A quieter start, one more review pass." }], recommended: "thu" }] }, thread);
      return rows(hub, "ask").find((a) => a.title === title && a.thread === thread)?.id;
    };
    const request = async (project, title, profile = "", integration = "github") => {
      if (integration === "github") cmd(hub, "integration.set_access", { place: { kind: "project", project }, integration_id: "github", all_profiles: false, max_capability_tier: "standard", profiles: [{ profile: work, max_capability_tier: "read_only" }] });
      const thread = newThread(project, title);
      cmd(hub, "thread.send", { thread, text: `show me integrations ${integration} ${profile}`.trim() });
      const mine = () => rows(hub, "integration_access_request").find((r) => r.thread === thread)?.id;
      for (let i = 0; i < 60 && !mine(); i++) await sleep(500);
      assert.ok(mine(), `an access request from ${title}`);
      return { id: mine(), thread };
    };

    /** One from another machine: asked while its owner lets other machines use it, then turned off by them. */
    const fromElsewhere = async (project) => {
      cmd(hub, "integration.update", { connection: gitlab, proxy_allowed: true });
      const asked = await request(project, "Release notes", "", "gitlab");
      cmd(hub, "integration.update", { connection: gitlab, proxy_allowed: false });
      return asked;
    };

    let touched = false;
    for (const f of FRAMES) for (const [mode, theme] of MODES) {
      const tag = `${f.name} ${theme}`;
      console.log(`# ${tag}`);
      const project = newProject(`Launch ${theme}`);
      const shop = newProject(`Storefront ${theme}`);
      const launch = newThread(project, "Launch prep");
      const ask = raise(launch, "Pick the release day");
      const req = await request(project, "Checkout errors");
      const account = await request(shop, "Mirror the repo", "personal");
      const no = await request(shop, "Refund webhook");
      const away = await fromElsewhere(shop);
      const arabic = f.name === "desktop" ? raise(newThread(project, "تجهيز الإطلاق"), "Pick the second day") : null;
      const ROLE = "مدير الإطلاق";
      const lead = f.name === "desktop" ? made(cmd(hub, "role.create", { scope: { kind: "project", project }, name: ROLE })) : null;
      const led = lead ? ledAsk(project, "Venue booking", lead, launch, "Pick the venue day") : null;
      const both = lead ? ledAsk(project, "حجز القاعة", lead, launch, "Pick the hall day") : null;

      await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: !!f.finger });
      if (f.finger && !touched) await app.send("Emulation.setTouchEmulationEnabled", { enabled: (touched = true), maxTouchPoints: 5 });
      await app.send("Page.navigate", { url: "about:blank" });
      await sleep(200);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      // Every ask answered from here is one the hub refuses: an option its question never had.
      await app.run(`(() => { const p = __pill.the(), o = p.send.bind(p); p.send = (n, a, opts) => o(n, n === 'ask.answer' ? { ...a, value: { kind: 'chosen', options: ['nope'] } } : n === 'ask.answer_many' ? { ...a, answers: a.answers.map((x) => ({ ...x, value: { kind: 'chosen', options: ['nope'] } })) } : a, opts); return true; })()`);

      const shot = async (what) => {
        await app.run(`(document.activeElement?.blur?.(), new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`);
        if (!SHOTS) return;
        await sleep(500);
        await app.shot(join(SHOTS, `${what}-${f.name}-${theme}.png`));
      };
      const dir = (rtl) => app.run(`(${rtl ? "document.documentElement.dir = 'rtl'" : "document.documentElement.removeAttribute('dir')"}, true)`);
      const list = async (inside, ...ids) => {
        await app.run(`__pill.go({ project: ${J(inside)}, screen: { kind: "needs" } })`);
        for (const id of ids) await app.until(`!!${row(id)}`, 20_000);
      };
      /** Opened as a member does: from its row, beside the list where there is room. */
      const open = async (inside, id, ready = ".akb .btn.pri") => {
        await list(inside, id);
        await app.run(`(${row(id)}.click(), true)`);
        await app.until(`!!${view(id)}?.querySelector(${J(ready)}) && !!${view(id)}.querySelector('.akv-from a.ask-from-l')`, 20_000);
        await app.until(`${view(id)}.querySelector('.akv-from a.ask-from-l').textContent !== 'its thread'`, 10_000);
      };
      const foot = (id) => app.run(`(() => { const v = ${view(id)}; v.scrollTop = v.scrollHeight; return true; })()`);

      // ---- The list: one weight for both rows.
      await list(project, ask, req.id);
      if (f.split) await open(project, req.id);
      const [a, r] = [await app.run(TITLE(ask)), await app.run(TITLE(req.id))];
      is(a.weight, "600", `${tag}: the ask's row`);
      is(r, a, `${tag}: the request's row beside it`);
      const from = await app.run(`${row(req.id)}.parentElement.querySelector(':is(.akr-who, .mbi-who)').textContent`);
      is(from, f.phone ? "Hive" : "Hive in Checkout errors", `${tag}: who asked, in the request's row as on its page`);
      await shot("inbox-rows");

      // ---- The line that says who asked: on each page, left to right and right to left.
      const head = async (id, inside, thread, says, rtl) => {
        const what = `${tag}: ${says}${rtl ? ", right to left" : ""}`;
        await dir(rtl);
        const h = await app.run(HEAD(id));
        is(h.says, says, what);
        is(h.href, `#/p/${inside}/t/${thread}`, `${what}: the thread it opens`);
        ok(h.who.l < h.link.l && h.who.r <= h.link.l + 1, `${what}: who, then the thread, reading on: ${J(h)}`);
        near(rtl ? h.tag.l - h.link.r : h.who.l - h.tag.r, 12, 1, `${what}: the project on the page's start edge, 12px off the phrase`);
        near(h.who.mid, h.link.mid, 1, `${what}: one line`);
        near(h.tag.mid, h.link.mid, 1.5, `${what}: the project on it`);
        ok(h.over.every((x) => x <= 1) && h.page <= 1, `${what}: nothing past the line: ${J(h)}`);
        return h;
      };
      await open(project, ask);
      await head(ask, project, launch, "Hive in Launch prep", false);
      await head(ask, project, launch, "Hive in Launch prep", true);
      await shot("rtl-ask");
      await dir(false);
      await open(project, req.id);
      await head(req.id, project, req.thread, "Hive in Checkout errors", false);
      await head(req.id, project, req.thread, "Hive in Checkout errors", true);
      await shot("rtl-access");
      await dir(false);
      if (arabic) {
        // An Arabic title reads its own way inside the phrase and turns nothing around it.
        const thread = rows(hub, "ask").find((x) => x.id === arabic).thread;
        await open(project, arabic);
        for (const rtl of [false, true]) await head(arabic, project, thread, "Hive in تجهيز الإطلاق", rtl);
        is(await app.run(`getComputedStyle(${view(arabic)}.querySelector('.ask-from-l > bdi')).direction`), "rtl", `${tag}: the Arabic title's own direction`);
        await dir(false);
        // An Arabic role's name as well, before a thread's title of either language, on a page of either direction.
        for (const [id, title] of [[led, "Venue booking"], [both, "حجز القاعة"]]) {
          const at = rows(hub, "ask").find((x) => x.id === id).thread;
          await open(project, id);
          for (const rtl of [false, true]) await head(id, project, at, `${ROLE} in ${title}`, rtl);
          is(await app.run(`getComputedStyle(${view(id)}.querySelector('.ask-from-w > bdi')).direction`), "rtl", `${tag}: the Arabic role's own direction`);
          await dir(false);
        }
      }

      // ---- No room for the names: the thread gives way first, then the project; who asked is read and nothing leaves the line.
      await open(project, req.id);
      const tight = await app.run(`(() => {
        const p = ${view(req.id)}.querySelector('.akv-m > .akv-from'), n = p.querySelector('.akp-n'), a = p.querySelector('.ask-from-l > bdi'), t = p.querySelector('.ask-from-t'), was = [n.textContent, a.textContent, p.style.cssText];
        const w = (e) => Math.round(e.getBoundingClientRect().width), read = () => ({ project: w(n), whole: n.scrollWidth <= n.clientWidth + 1, thread: w(a), cut: a.scrollWidth > a.clientWidth + 1, over: [p, t].map((e) => e.scrollWidth - e.clientWidth), past: t.getBoundingClientRect().right - p.getBoundingClientRect().right });
        a.textContent = 'Checkout errors on every storefront since the certificate was renewed on Thursday night, and what it left behind';
        const long = read();
        p.style.cssText = 'width:150px;flex:none'; n.textContent = 'Northfield wholesale storefront and returns portal';
        const none = read();
        n.textContent = was[0]; a.textContent = was[1]; p.style.cssText = was[2];
        return { long, none };
      })()`);
      ok(tight.long.cut && tight.long.whole && tight.long.thread > 60 && tight.long.over.every((x) => x <= 1), `${tag}: a long thread ends in an ellipsis, the project whole: ${J(tight.long)}`);
      ok(tight.none.thread <= 1 && !tight.none.whole && tight.none.project > 0 && tight.none.over.every((x) => x <= 1) && tight.none.past <= 1, `${tag}: at 150px the project gives way after the thread, who asked read: ${J(tight.none)}`);

      // ---- A refusal: on the bar's middle, an ask's and a request's.
      const why = async (id, what, was) => {
        // Read before anything scrolls: the button the finger is still over.
        const now = await app.run(PRESSED(id));
        const one = await app.run(WHY(id));
        console.log(`  ${what}, the button: ${J([was, now])}`);
        near(now.top, was.top, 1, `${tag} ${what}: the button stays where it was pressed`);
        near(now.h, was.h, 1, `${tag} ${what}: the button's height`);
        ok(one.over, `${tag} ${what}: over the button: ${J(one)}`);
        console.log(`  ${what}: ${J(one)}`);
        ok(one.says.trim().length > 0, `${tag} ${what}: why`);
        near(one.off, 0, one.lines === 1 ? 1.5 : 12, `${tag} ${what}: on the bar's middle`);
        for (const [n, w] of [["as said", one], ["several lines", await app.run(WHY(id, "Pill couldn't send your answer. ".repeat(12).trim()))]]) {
          if (n !== "as said") ok(w.lines > 1, `${tag} ${what}: several lines: ${J(w)}`);
          near(w.mark, 0, 2, `${tag} ${what}, ${n}: the mark on the first line`);
          near(w.gap, 6, 1, `${tag} ${what}, ${n}: the mark by the words`);
          ok(w.starts.every((x) => Math.abs(x - w.starts[0]) <= 1), `${tag} ${what}, ${n}: one start edge: ${J(w)}`);
          ok(w.past <= 0 && w.clear >= 0, `${tag} ${what}, ${n}: inside the bar, clear of the button: ${J(w)}`);
        }
      };
      await open(project, ask);
      await app.run(`(${view(ask)}.querySelector('.aop-o input').click(), true)`);
      await foot(ask);
      const askAt = await app.run(PRESSED(ask));
      await app.run(`(${view(ask)}.querySelector('.akb .btn.pri').click(), true)`);
      await app.until(`!!${view(ask)}?.querySelector('.akb .ask-err')`, 15_000);
      await why(ask, "ask refused", askAt);
      await foot(ask);
      await shot("refused-ask");
      // What the app said of it over the page is put away, so the next frames show their heads.
      await app.run(`(__pillFocus.dropToast(), true)`);
      await app.until(`!document.querySelector('.u-toast-item')`, 10_000);
      await open(shop, no.id);
      cmd(hub, "thread.archive", { thread: no.thread });
      await app.run(`(${view(no.id)}.querySelectorAll('.aop-o input')[1].click(), true)`);
      await app.until(`${view(no.id)}.querySelector('.akb .btn.pri').textContent.trim() === 'Allow once'`, 5_000);
      await foot(no.id);
      const noAt = await app.run(PRESSED(no.id));
      await app.run(`(${view(no.id)}.querySelector('.akb .btn.pri').click(), true)`);
      await app.until(`!!${view(no.id)}?.querySelector('.akb .ask-err')`, 15_000);
      await why(no.id, "request refused", noAt);
      await foot(no.id);
      await shot("refused-access");

      // ---- A long account, on the page and in its thread's card.
      await open(shop, account.id);
      const profile = async (scope, what) => {
        const p = await app.run(PROFILE(scope));
        console.log(`  ${what}: ${J(p)}`);
        is([p.says, p.wbr, p.pieces.at(-1)], [`Personal, ${ACCOUNT}`, 1, ACCOUNT.split("@")[1]], `${tag} ${what}: the account whole, one place to break`);
        ok(p.past <= 1 && p.local === 1 && p.cuts.every((c) => c.endsWith("-")), `${tag} ${what}: never mid-word: ${J(p)}`);
        if (f.phone) ok(p.turns, `${tag} ${what}: the domain starts a line: ${J(p)}`);
      };
      await profile(view(account.id), "account");
      await shot("long-account");
      await app.run(`__pill.go({ project: ${J(shop)}, screen: { kind: "thread", id: ${J(account.thread)} } })`);
      const card = `document.querySelector(${J(`details.um-int-card[data-id="${account.id}"]`)})`;
      await app.until(`!!${card}?.querySelector('.um-int-asked')`, 20_000);
      await profile(card, "account in its thread");
      // Its head, and the head of the card that asks to connect one, in the same thread: each part on the title's first line.
      const heads = async () => {
        for (const [what, c] of [["the request's card", card], ["the Connect card", `document.querySelector('details.um-int-card[data-kind="integration_suggest"]')`]]) {
          await app.until(`!!${c}?.querySelector('.ue-card-t')`, 20_000);
          const h = await app.run(CARDHEAD(c));
          console.log(`  ${what}: ${J(h)}`);
          ok(Math.abs(h.icon) <= 1 && Math.abs(h.chev) <= 1 && h.order && Math.abs(h.end) <= 1 && h.past <= 1, `${tag}: ${what}'s icon and chevron on its title's first line: ${J(h)}`);
          if (f.phone && c === card) ok(h.lines > 1, `${tag}: ${what}'s title wraps in its own column: ${J(h)}`);
          ok(f.phone && c !== card ? h.under >= -1 : h.under === null, `${tag}: ${what}'s kind under its title, on a phone: ${J(h)}`);
        }
      };
      await heads();
      await shot("long-account-thread");

      // ---- From another machine: the way to Settings a link while the request is open, on its page and in its card.
      const way = async (scope, what, says) => {
        const w = await app.run(WAY(scope));
        console.log(`  ${what}: ${J(w)}`);
        is([w.says, w.color === w.bright, w.color === w.quiet, w.under], [says, true, false, ["underline", "3px", "auto"]], `${tag} ${what}: the way to Settings, a link`);
        near(w.edge, 0, 1, `${tag} ${what}: on the facts' edge`);
        if (f.finger) ok(w.h >= 44, `${tag} ${what}: a finger's 44px: ${w.h}`);
        else {
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: w.x, y: w.y });
          const over = await app.run(WAY(scope));
          is([over.color === over.bright, over.under[2]], [true, "2px"], `${tag} ${what}: under the pointer`);
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
        }
      };
      await open(shop, away.id, ".um-int-only-on");
      await app.run(`(${view(away.id)}.querySelector('.um-int-only-go').scrollIntoView({ block: 'nearest' }), true)`);
      await way(view(away.id), "from another machine", "Open GitLab");
      if (f.name === "desktop" || f.name === "ipad-portrait") await shot("remote-access");
      await app.run(`__pill.go({ project: ${J(shop)}, screen: { kind: "thread", id: ${J(away.thread)} } })`);
      const awayCard = `document.querySelector(${J(`details.um-int-card[data-id="${away.id}"]`)})`;
      await app.until(`!!${awayCard}?.querySelector('.um-int-only-on')`, 20_000);
      await sleep(800);
      await app.run(`(${awayCard}.scrollIntoView({ block: 'center' }), true)`);
      await way(awayCard, "from another machine, in its thread", "Open GitLab");
      if (f.name === "ipad-portrait" || f.name === "phone") await shot("remote-access-thread");

      // ---- Answered: the chip on the head's line, and the way to Settings a link.
      await open(project, req.id);
      await app.run(`(${view(req.id)}.querySelector('.akb .btn.pri').click(), true)`);
      for (let i = 0; i < 40 && rows(hub, "integration_access_request").find((x) => x.id === req.id)?.state !== "answered"; i++) await sleep(250);
      await app.run(`(__pillFocus.dropToast(), __pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(req.id)} } }), true)`);
      await app.until(`${view(req.id)}?.dataset.state === 'answered' && !document.querySelector('.u-toast-item') && !!${view(req.id)}.querySelector('.akq-b > .um-int-only-go')`, 20_000);
      const done = await head(req.id, project, req.thread, "Hive in Checkout errors", false);
      if (f.phone) ok(done.chip.mid - done.line.mid >= 24 && Math.abs(done.chip.l - done.tag.l) <= 1, `${tag}: Answered under the line, on its edge: ${J(done)}`);
      else ok(Math.abs(done.chip.mid - done.link.mid) <= 1 && done.chip.r < done.tag.l, `${tag}: Answered before the project, on its line: ${J(done)}`);
      const link = await app.run(WAY(view(req.id)));
      is([link.says, link.color === link.bright, link.color === link.quiet, link.under], ["Open GitHub", true, false, ["underline", "3px", "auto"]], `${tag}: the way to Settings, a link`);
      near(link.edge, 0, 1, `${tag}: on the facts' edge`);
      if (f.finger) ok(link.h >= 44, `${tag}: a finger's 44px: ${link.h}`);
      else {
        await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
        await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
        await app.run(`(${view(req.id)}.querySelector('.akq-b > .um-int-only-go').focus(), true)`);
        is((await app.run(WAY(view(req.id)))).under[2], "2px", `${tag}: the keyboard's place on it`);
      }
      await shot("answered-access");
      // The line's link goes to the thread that asked.
      await app.run(`(${view(req.id)}.querySelector('.akv-from a.ask-from-l').click(), true)`);
      await app.until(`location.hash === ${J(`#/p/${project}/t/${req.thread}`)}`, 10_000);
      // Opened from that thread it stands under it: the trail over the title names the thread, so the line says who asked alone.
      await app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(req.id)} } }), true)`);
      await app.until(`!!${view(req.id)}?.querySelector('.akv-from .ask-from-w') && !!${view(req.id)}.querySelector('nav.u-cr .u-cr-it[data-parent] > .u-cr-a')`, 20_000);
      const under = await app.run(`(() => { const v = ${view(req.id)}, p = v.querySelector('.akv-from'); return { up: v.querySelector('nav.u-cr .u-cr-it[data-parent] > .u-cr-a').textContent.trim(), says: p.querySelector('.ask-from-t').textContent, links: p.querySelectorAll('a').length, tag: !!p.querySelector('.akp') }; })()`);
      is(under, { up: "Checkout errors", says: "Hive", links: 0, tag: true }, `${tag}: under its thread, the thread is said once`);
    }
    const errors = app.said.filter((s) => s.level === "error" && !s.text.startsWith("[network]")).map((s) => s.text.slice(0, 300));
    assert.deepEqual(wrong, [], wrong.join("\n"));
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
  }
});
