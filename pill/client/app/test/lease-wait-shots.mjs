// Pictures of a turn held for its harness's account lease (waves/active #37110) for looking at by eye, as the UI
// Quality Gate asks: the live end's `LeaseWait` card (`Antigravity quota limit`, its retry countdown, the broker's
// words under it, then `Reset in Xm`, `Waited Xm`, `Attempt N` each in a column, never a `·`) on a discussion (its one
// Stop in the composer) and on a helper thread (no composer: its one Stop in the card's top row), at the desktop (1440x900, a mouse), a tablet (834x1194, a
// finger) and a phone (390x844, a finger), each in Ink and Paper. End to end: a stand-in pill-router that refuses every
// lease (503, `Retry-After: 900`), so the demo's real hub holds each turn and says why (`hub.lease_wait`). Not a test.
// CHROME=… node test/lease-wait-shots.mjs <folder>

import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "artifacts/lease-wait-qa");
mkdirSync(out, { recursive: true });
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

// pill-router, standing in: every lease refused, none of its accounts free for fifteen minutes.
const router = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    res.writeHead(503, { "content-type": "application/json", "retry-after": "900" });
    res.end(J({ error: { type: "overloaded_error", message: "every pooled account is at its quota until its five-hour window resets, then the hub asks again" } }));
  });
});
await new Promise((r) => router.listen(0, "127.0.0.1", r));
const routerUrl = `http://127.0.0.1:${router.address().port}`;
// The demo's hub asks it, and asks again every 25 s (so a picture shows a later attempt), for two hours at most.
process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_ANTIGRAVITY_GRANT_BROKER_URL: routerUrl, PILL_HUB_RETRY_MOST_MS: "25000", PILL_HUB_RETRY_TRIES: "500", PILL_HUB_RETRY_FOR_MS: "7200000" });

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];
const summary = [];

async function shoot(app, name) {
  await wait(400);
  const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`shot ${name}`);
}

async function mode(app, m) {
  await app.run(`(() => { document.documentElement.dataset.mode = ${J(m)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(m)})); return true; })()`);
  await wait(250);
}

/** What the live end shows, read from the page: its words, and every Stop on the thread's screen. */
const readEnd = `(() => {
  const th = document.querySelector('.th');
  const l = th?.querySelector('.lsw');
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const stops = [...(th?.querySelectorAll('button') ?? [])].filter((b) => visible(b) && /^(Stop|Stopping)$/.test((b.getAttribute('aria-label') || b.textContent || '').trim()));
  const stop = l?.querySelector('.lsw-stop');
  const r = stop?.getBoundingClientRect();
  return {
    lease: !!l,
    title: l?.querySelector('.lsw-r')?.textContent?.trim() ?? '',
    countdown: l?.querySelector('.lsw-t')?.textContent?.trim() ?? '',
    facts: [...(l?.querySelectorAll('.lsw-f .lsw-k') ?? [])].map((k) => k.textContent.trim()),
    why: l?.querySelector('.lsw-why')?.textContent?.replace(/\\s+/g, ' ').trim() ?? '',
    // The broker's words under the title, above the facts, inside the card, two lines at most.
    whyRow: (() => {
      const w = l?.querySelector('.lsw-why');
      const f = l?.querySelector('.lsw-f');
      if (!w || !l) return null;
      const wr = w.getBoundingClientRect();
      const lr = l.getBoundingClientRect();
      const fr = f?.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(w).lineHeight) || 20;
      return { above: !fr || wr.bottom <= fr.top + 1, inside: wr.left >= lr.left - 1 && wr.right <= lr.right + 1, lines: Math.round(wr.height / line), twoLinesMost: wr.height <= 2 * line + 1 };
    })(),
    // One of the thread's cards: painted --panel, rounded, no border or shadow; and no mid-dot anywhere on it.
    card: (() => {
      if (!l) return null;
      const probe = document.createElement('i');
      probe.style.background = 'var(--panel)';
      l.parentElement.appendChild(probe);
      const panel = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const cs = getComputedStyle(l);
      const lr = l.getBoundingClientRect();
      const msgs = l.closest('.msgs');
      const mr = msgs?.getBoundingClientRect();
      const pad = msgs ? parseFloat(getComputedStyle(msgs).paddingLeft) + parseFloat(getComputedStyle(msgs).paddingRight) : 0;
      return { panel: cs.backgroundColor === panel && panel !== 'rgba(0, 0, 0, 0)', radius: cs.borderTopLeftRadius, border: cs.borderTopStyle !== 'none' && parseFloat(cs.borderTopWidth) > 0, shadow: cs.boxShadow !== 'none', width: Math.round(lr.width), rail: mr ? Math.round(mr.width - pad) : null };
    })(),
    dots: (l?.textContent ?? '').includes('\u00b7'),
    // Stop's pill painted a --control step off the card (never the card's own fill, bare words floating on it).
    stopPaint: stop && l ? { stop: getComputedStyle(stop).backgroundColor, card: getComputedStyle(l).backgroundColor } : null,
    // The title row as tall as the title (never stretched by a 44px Stop): one line wide, two (the countdown under it) on a phone.
    topH: l?.querySelector('.lsw-top') ? Math.round(l.querySelector('.lsw-top').getBoundingClientRect().height) : null,
    stopInside: (() => {
      if (!r || !l) return null;
      const lr = l.getBoundingClientRect();
      return r.top >= lr.top - 0.5 && r.bottom <= lr.bottom + 0.5 && r.right <= lr.right + 0.5;
    })(),
    composer: !!th?.querySelector('form.comp'),
    stops: stops.length,
    inlineStop: r ? { w: Math.round(r.width), h: Math.round(r.height) } : null,
    thinking: [...(th?.querySelectorAll('.live .pls') ?? [])].some((p) => /Thinking/.test(p.textContent ?? '')),
    overflowX: document.scrollingElement.scrollWidth > document.documentElement.clientWidth + 1 || (l ? l.scrollWidth > l.clientWidth + 1 : false),
  };
})()`;

for (const [view, width, height, finger] of VIEWS) {
  // Bare: a workspace and its node, nothing seeded, so nothing else holds the machine's room and each turn is let in
  // at once (never queued for a slot), and nothing seeded is refused for the broker set from the start.
  const app = await openApp({ width, height, hover: !finger, scale: 1, bare: true });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.until(`!!window.__pill?.the`, 30_000);
    await app.run(`__pill.the().send("harness.add", { name: "antigravity", version: "1" }).answer.catch(() => null)`);
    // Made, and known to the hub (a helper's row is the hub's to send when it is opened, not this device's list's).
    const create = async (args) => {
      const made = await app.run(`__pill.the().send("thread.create", ${J(args)}).answer`);
      const id = made?.output?.row?.id ?? made?.row?.id;
      if (!id) throw new Error(`no thread: ${J(made)}`);
      for (let i = 0; i < 100 && !rows(app.hub, "thread").some((t) => t.id === id); i++) await wait(100);
      return id;
    };
    const say = (thread, text) => app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: ${J(text)} }).answer`);
    // A discussion: its composer owns the one Stop.
    const discussion = await create({ project: null, title: "Draft the launch notes", harness: "antigravity" });
    await say(discussion, "Draft the launch notes from the merged work");
    // A helper of it: read, not messaged (no composer), so its one Stop is at its live end.
    const task = await create({ project: null, title: "Patch the gateway config", harness: "antigravity", parent: { thread: discussion, as: "helper" } });
    await say(task, "Patch the gateway config and open a PR");
    // Held, asked again, and waited a minute (as the hub has it): every token has something to say.
    const hubWait = (id) => rows(app.hub, "thread").find((t) => t.id === id)?.lease_wait ?? null;
    const deadline = Date.now() + 180_000;
    for (;;) {
      const waits = [discussion, task].map(hubWait);
      if (waits.every((w) => w && w.attempt >= 2 && Date.now() - w.since >= 61_000)) break;
      if (Date.now() > deadline) throw new Error(`not held long enough: ${J(waits)} ${J([discussion, task].map((id) => rows(app.hub, "thread").find((t) => t.id === id)?.state))}`);
      await wait(2_000);
    }
    for (const [kind, id] of [
      ["discussion", discussion],
      ["worker", task],
    ]) {
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
      await app.until(`!!document.querySelector('.th .lsw')`, 30_000).catch(async (e) => Promise.reject(new Error(`${e.message}: page row ${J(await app.run(`__pill.the().row('thread', ${J(id)})?.lease_wait ?? null`))}, hub ${J(hubWait(id))}`)));
      // The page's copy caught up with the hub's: its facts say the attempt and the wait.
      await app.until(`/Attempt \\d/.test(document.querySelector('.th .lsw-f')?.textContent ?? '') && /Waited/.test(document.querySelector('.th .lsw-f')?.textContent ?? '')`, 30_000).catch(() => console.log(`note ${view} ${kind}: facts not caught up`));
      for (const m of ["ink", "paper"]) {
        await mode(app, m);
        const name = `${view}-${m}-${kind}`;
        await shoot(app, name);
        summary.push({ shot: `${name}.png`, view, mode: m, kind, ...(await app.run(readEnd)) });
      }
    }
  } catch (e) {
    console.log(`fail ${view}: ${String(e?.message ?? e).slice(0, 2000)}`);
    console.log(app.demoLog().split("\n").slice(-40).join("\n"));
    summary.push({ view, error: String(e?.message ?? e).slice(0, 600) });
  } finally {
    await app.close();
  }
}
router.close();
writeFileSync(join(out, "summary.json"), `${J(summary, null, 2)}\n`);
console.log(J(summary, null, 2));
// The stand-in's words, the hub's envelope off them (`pill-router has no Antigravity account it can lease (503): `):
// long enough to wrap on a phone, where the card holds them to two lines.
const WHY = "Every pooled account is at its quota until its five-hour window resets, then the hub asks again";
const whyOff = (s) => s.why !== WHY || !s.whyRow?.above || !s.whyRow?.inside || !s.whyRow?.twoLinesMost || (s.view === "phone" && s.whyRow?.lines !== 2);
const cardOff = (s) => !s.card?.panel || s.card.radius !== "12px" || s.card.border || s.card.shadow || s.dots || /·|lease/i.test(s.title) || s.title !== "Antigravity quota limit";
const stopOff = (s) => s.kind === "worker" && !(s.inlineStop && s.stopInside && s.stopPaint && s.stopPaint.stop !== s.stopPaint.card && s.stopPaint.stop !== "rgba(0, 0, 0, 0)" && (s.view === "desktop" || (s.inlineStop.h >= 44 && s.inlineStop.w >= 44)));
const topOff = (s) => !(s.topH > 0 && s.topH <= (s.view === "phone" ? 44 : 24));
const factsOff = (s) => !/^Reset in \d+m\|Waited \d+m\|Attempt \d+$/.test((s.facts ?? []).join("|"));
const bad = summary.filter((s) => s.error || !s.lease || s.thinking || s.overflowX || whyOff(s) || cardOff(s) || stopOff(s) || topOff(s) || factsOff(s) || s.stops !== 1 || (s.kind === "worker") === s.composer || (s.kind === "discussion" && s.inlineStop));
for (const s of bad) console.log(`off: ${s.shot ?? s.view} ${J({ why: whyOff(s), card: cardOff(s), stop: stopOff(s), top: topOff(s), facts: factsOff(s) })}`);
if (bad.length) {
  console.log(`lease-wait-shots: ${bad.length} shot(s) off the spec`);
  process.exit(1);
}
