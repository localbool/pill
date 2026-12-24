// Pictures of in-thread Find (Wave F, wiki engineering/in-thread-search) for looking at by eye (UI Quality Gate L3):
// the Find bar with its matches painted and counted; a match far back stepped onto (the window jumped away from the
// live tail, `Viewing <date>` and `Jump to latest`); `Include linked` in the Side Panel (a sheet on a phone) and a
// linked thread opened with the Origin Return Strip; a sub-agent's run; a task; a contact's chat. Desktop 1440x900,
// tablet 834x1194 and phone 390x844 (both touch, coarse pointer), Ink (dark) and Paper (light). Not a test: a step the
// build lacks is noted and its picture taken as the screen stands.
// CHROME=… node test/thread-find-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const cmd = (hub, name, args, as) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub, ...(as ? ["--as-thread-id", as] : [])]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const made = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? null;
const out = resolve(process.argv[2] ?? "shots/thread-find");
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));

/** The long thread's helper: a thread linked to it that matches too. */
function seed(hub, origin) {
  const o = rows(hub, "thread").find((t) => t.id === origin);
  const child = made(cmd(hub, "thread.create", { project: o?.project ?? null, title: "Artifact store audit", harness: "claude-code", parent: { thread: origin, as: "helper" } }, origin));
  // Said to it from the origin's seat (a helper is an agent's to message, not the member's).
  const sent = child ? cmd(hub, "thread.send", { thread: child, text: "Check the artifact store retention window against today's numbers." }, origin) : null;
  const row = rows(hub, "thread").find((t) => t.id === child);
  notes.push(`seed: helper ${child ? "made" : "refused"}, send ${J(sent?.ok ?? sent?.result?.ok ?? null)} ${J(sent).slice(0, 200)}, parent ${J(row?.parent ?? null)}`);
  // A thread whose turn starts a sub-agent (the demo's action language turn), for a run opened as a thread.
  const run = made(cmd(hub, "thread.create", { project: o?.project ?? null, title: "Action language", harness: "claude-code" }));
  if (run) cmd(hub, "thread.send", { thread: run, text: "show me the action language" });
  return { child, run };
}

const DEVICES = (process.env.SHOTS_DEVICES ?? "desktop,tablet,phone").split(",");
for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
].filter(([d]) => DEVICES.includes(d))) {
  const app = await openApp({ width, height, long: 1, entries: 1200 });
  const touch = device !== "desktop";
  const tryStep = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      notes.push(`${device}: ${what}: ${String(e.message ?? e).slice(0, 300)}`);
    }
  };
  try {
    const origin = app.world.long?.[0];
    if (!origin) throw new Error("no long thread seeded");
    // The long history is told once its first turn ends: every picture waits for it.
    for (let i = 0; i < 600; i++) {
      if (Number(rows(app.hub, "thread").find((t) => t.id === origin)?.last_seq ?? 0) > 400) break;
      await wait(1000);
    }
    const s = seed(app.hub, origin);
    // The helper's message is said once its turn takes it in: the linked pictures wait for it (a minute at most).
    for (let i = 0; i < 60; i++) {
      if (Number(rows(app.hub, "thread").find((t) => t.id === s.child)?.last_seq ?? 0) >= 2) break;
      await wait(1000);
    }
    notes.push(`${device}: helper last_seq ${rows(app.hub, "thread").find((t) => t.id === s.child)?.last_seq ?? 0}`);
    notes.push(`${device}: origin ${origin}, helper ${s.child}`);
    const items = rows(app.hub, "item");
    const task = items.find((i) => i.claim?.thread) ?? items.find((i) => (i.past_claims ?? []).length);
    const chatThread = rows(app.hub, "thread").find((t) => t.origin?.kind === "channel" && t.origin?.channel && t.origin?.contact);
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const go = async (project, screen) => {
      await app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
      await wait(900);
    };
    const shot = async (scene, theme) => {
      await wait(600);
      await app.shot(join(out, `${device}-${theme}-${scene}.png`));
    };
    /** Find opened as a person opens it: ⌘F on the desktop, the head's Find control under a finger. */
    const openFind = async (within) => {
      if (touch) await app.run(`(() => { const b = [...document.querySelectorAll(${J(`${within} .tf-open`)})].find((e) => e.offsetParent !== null); if (!b) throw new Error('no Find control'); b.click(); return true; })()`);
      // The platform's own key: ⌘F on a Mac, Ctrl+F elsewhere (Ctrl+F on a Mac stays the field's).
      else await app.run(`(() => { const mac = /Mac|iPhone|iPad/.test(navigator.userAgent); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true })); return true; })()`);
      await app.until(`!!document.querySelector('.tf-in')`, 10_000);
    };
    const type = (text) =>
      app.run(`(() => { const i = [...document.querySelectorAll('.tf-in')].find((e) => e.offsetParent !== null); i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${J(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const key = (k, shift = false) => app.run(`(() => { const i = [...document.querySelectorAll('.tf-in')].find((e) => e.offsetParent !== null); i.dispatchEvent(new KeyboardEvent('keydown', { key: ${J(k)}, shiftKey: ${shift}, bubbles: true, cancelable: true })); return true; })()`);
    const counted = () => app.until(`(() => { const n = [...document.querySelectorAll('.tf-n')].find((e) => e.offsetParent !== null); return n && /\\d/.test(n.textContent) ? n.textContent : ''; })()`, 20_000);
    const press = (sel) => app.run(`(() => { const b = [...document.querySelectorAll(${J(sel)})].find((e) => e.offsetParent !== null); if (!b) throw new Error('none: ' + ${J(sel)}); b.click(); return true; })()`);
    const closeFind = () => key("Escape").catch(() => {});
    /** What the hub answers and what the window holds, said in the notes: a picture that went wrong says why. */
    const diag = async (q) =>
      notes.push(
        `${device} diag ${J(q)}: ${await app
          .run(
            `__pill.the().read("thread.find", { thread: ${J(origin)}, query: ${J(q)}, limit: 5 }).then((p) => JSON.stringify({ n: p.hits.length, total: p.total_matches, exact: p.total_exact, scanned: p.scanned, more: p.has_more, hits: p.hits.slice(0, 3).map((h) => ({ mine: h.thread_id === ${J(origin)}, rel: h.relation, seq: h.seq, last: h.last_seq, block: h.block, k: h.message_kind, mc: h.match_count, sup: h.superseded, sn: h.snippet.slice(0, 50) })) }), (e) => "ERR " + e.message)`,
          )
          .catch((e) => "ERR " + e.message)}`,
      );
    const win = async (what) => {
      const w = await app.run(`(() => { const w = __pill.the().thread(${J(origin)}); if (!w) return 'none'; const s = w.pieces.map((p) => p.seq); return JSON.stringify({ n: s.length, after: w.after, last: w.last, lo: Math.min(...s), hi: Math.max(...s), detached: !!w.detached, jumping: w.jumping ?? null, jumped: w.jumped ?? null, failed: w.jumpFailed ?? null }); })()`).catch((e) => "ERR " + e.message);
      notes.push(`${device} window ${what}: ${w}`);
    };

    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      const project = rows(app.hub, "thread").find((t) => t.id === origin)?.project ?? null;

      // 1. The Find bar: the matches painted, the current one set apart, counted.
      await go(project, { kind: "thread", id: origin });
      if (theme === "dark") for (const q of ["gateway", "artifact store", "numbers"]) await diag(q);
      if (theme === "dark") await win("open");
      if (theme === "dark")
        notes.push(
          `${device} diag linked: ${await app
            .run(`__pill.the().read("thread.find", { thread: ${J(origin)}, query: "artifact store", include_linked: true, limit: 10 }).then((p) => JSON.stringify({ n: p.hits.length, linked: p.linked_thread_count, hits: p.hits.map((h) => [h.relation, h.thread_title, h.seq]) }), (e) => "ERR " + e.message)`)
            .catch((e) => "ERR " + e.message)}`,
        );
      await tryStep("1 find", async () => {
        await app.until(`!!document.querySelector('.th .msgs [data-k]')`, 20_000);
        await openFind(".th");
        await type("gateway");
        notes.push(`${device} ${theme}: 1 count ${await counted()}`);
        await key("Enter", true);
        await wait(900);
      });
      await shot("1-find-bar", theme);

      // 2. A match far back: the window jumps away from the live tail.
      await tryStep("2 jump", async () => {
        await type("artifact store");
        notes.push(`${device} ${theme}: 2 count ${await counted()}`);
        // Round the newest end to the oldest: the thread's first messages, far from the live tail.
        await wait(800);
        for (let i = 0; i < 2; i++) await key("Enter"), await wait(600);
        await app.until(`!!document.querySelector('.tf-jump')`, 30_000).catch(async (e) => {
          await win("after steps");
          throw e;
        });
        // The match stepped onto stands whole below the bar, never under it (Step 3 V-P1-1).
        await wait(900);
        const clear = await app.run(`(() => { const h = CSS.highlights?.get('pill-find-current'); const r = h && [...h][0]; const f = [...document.querySelectorAll('.tf-float')].find((e) => e.offsetParent !== null); if (!r || !f) return 'no current match or bar'; const a = r.getBoundingClientRect(), b = f.getBoundingClientRect(); return a.top >= b.bottom || a.bottom <= b.top || a.right <= b.left || a.left >= b.right ? 'clear' : 'under the bar: ' + JSON.stringify([a.top, a.bottom, b.top, b.bottom]); })()`);
        notes.push(`${device} ${theme}: 2 match ${clear}`);
        if (clear !== "clear") throw new Error(`2 match ${clear}`);
        notes.push(`${device} ${theme}: 2 banner ${await app.run(`document.querySelector('.tf-jump')?.textContent`)}`);
      });
      await shot("2-historical-jump", theme);

      // 3. Include linked: the Side Panel (a sheet on a phone), then a linked thread with the Origin Return Strip.
      await tryStep("3 linked", async () => {
        await press(".tf-opts .tf-t[aria-pressed]");
        await app.until(`!!document.querySelector('.tf-panel .tf-ph')`, 20_000);
        // The linked threads' answer, not the origin's alone from before the switch.
        await app.until(`document.querySelectorAll('.tf-panel .tf-pt').length > 1`, 20_000).catch(() => {});
        notes.push(`${device} ${theme}: 3 groups ${J(await app.run(`[...document.querySelectorAll('.tf-pg-h > span:first-child')].map((e) => e.textContent)`))}`);
        // The bar never lies over the results: beside them, or (no room) covered by them, dimmed (Step 4b V-P1-5).
        const lap = await app.run(`(() => { const b = [...document.querySelectorAll('.tf-bar')].find((e) => e.offsetParent !== null); const p = document.querySelector('.th > .lnp.tf-frame'); if (!b || !p) return 'missing'; const a = b.getBoundingClientRect(), q = p.getBoundingClientRect(); const ix = Math.min(a.right, q.right) - Math.max(a.left, q.left), iy = Math.min(a.bottom, q.bottom) - Math.max(a.top, q.top); if (ix <= 0 || iy <= 0) return 'clear'; const top = document.elementFromPoint(Math.max(a.left, q.left) + ix / 2, Math.max(a.top, q.top) + iy / 2); return top?.closest('.lnp') ? 'covered' : 'bar over the results'; })()`);
        notes.push(`${device} ${theme}: 3a bar ${lap} (${await app.run(`document.querySelector('.th.pane')?.dataset.tfPanel ?? ''`)})`);
        if (lap === "bar over the results") throw new Error("3a the Find bar lies over the linked results");
      });
      await shot("3a-include-linked", theme);
      await tryStep("3 strip", async () => {
        await app.run(`(() => { const t = [...document.querySelectorAll('.tf-pt')].find((e) => !e.hasAttribute('data-current')); t.querySelector('.tf-ph').click(); return true; })()`);
        await app.until(`!!document.querySelector('.tf-strip')`, 20_000);
        await wait(1200);
        // The match picked is seen at once: results lying over the thread are put away, and it stands clear of the bar.
        const away = await app.run(`(() => { const p = document.querySelector('.th > .lnp.tf-frame'); return !p ? 'away' : p.dataset.mode; })()`);
        const clear = await app.run(`(() => { const h = CSS.highlights?.get('pill-find-current'); const r = h && [...h][0]; const f = [...document.querySelectorAll('.tf-float')].find((e) => e.offsetParent !== null); if (!r || !f) return 'no current match or bar'; const a = r.getBoundingClientRect(), b = f.getBoundingClientRect(); const p = document.querySelector('.th > .lnp.tf-frame')?.getBoundingClientRect(); const under = (q) => q && !(a.top >= q.bottom || a.bottom <= q.top || a.right <= q.left || a.left >= q.right); return under(b) ? 'under the bar' : under(p) ? 'under the results' : 'clear'; })()`);
        notes.push(`${device} ${theme}: 3b results ${away}, match ${clear}`);
        if (clear !== "clear") {
          notes.push(`${device} ${theme}: 3b layout ${await app.run(`(() => { const sec = document.querySelector('.th.pane:not([data-covered])'); const m = sec?.querySelector(':scope > .msgs'); const f = sec?.querySelector('.tf-float'); const h = CSS.highlights?.get('pill-find-current'); const r = h && [...h][0]; const R = (e) => e && (({ top, bottom }) => [Math.round(top), Math.round(bottom)])(e.getBoundingClientRect()); return JSON.stringify({ open: sec?.hasAttribute('data-tf-open'), tfh: sec?.style.getPropertyValue('--tf-h'), pad: m && getComputedStyle(m).paddingTop, scroll: m?.scrollTop, msgs: R(m), bar: R(f), match: r && R(r), host: sec?.clientWidth }); })()`)}`);
          throw new Error(`3b match ${clear}`);
        }
        if (device !== "desktop" && away !== "away" && away !== "beside") throw new Error(`3b results still over the thread (${away})`);
      });
      await shot("3b-origin-return-strip", theme);
      await tryStep("3 back", async () => {
        await press(".tf-back");
        await app.until(`location.hash.includes(${J(origin)}) || !document.querySelector('.tf-strip')`, 10_000);
        await press(".tf-jump-b").catch(() => {});
        await closeFind();
      });

      // 4. A sub-agent's run, where there is one: Find in what it drew.
      await tryStep("4 run", async () => {
        if (!s.run) throw new Error("no thread for a run");
        await go(project, { kind: "thread", id: s.run });
        const k = await app.until(`(() => { const c = document.querySelector('.th .msgs [data-mc-key][data-kind="agent"], .th .msgs [data-mc-key][data-kind="subagent"]') ?? document.querySelector('.th .msgs .hb [data-mc-key], .th .msgs [data-mc-key]'); return c ? c.getAttribute('data-mc-key') : ''; })()`, 60_000);
        await go(project, { kind: "thread", id: s.run, run: `blk:${k}` });
        await app.until(`!!document.querySelector('.th-run-flow')`, 10_000);
        await openFind(".th");
        await type("the");
        await counted();
      });
      await shot("4-run-view", theme);
      await closeFind();

      // 5. A task: the thread that has it and those that had it, listed in place.
      await tryStep("5 task", async () => {
        if (!task) throw new Error("no task with a claim in the demo");
        await go(task.project ?? null, { kind: "outcome", id: task.outcome, item: task.id });
        await app.until(`!!document.querySelector('.tkd .tf-open')`, 15_000);
        await press(".tkd .tf-open");
        await type("the");
        // Its matches listed in place, never `No matches` under a count (Review 1 P1-1).
        await app.until(`document.querySelectorAll('.tf-hits .tf-ph').length > 0`, 20_000);
        notes.push(`${device} ${theme}: 5 listed ${await app.run(`document.querySelectorAll('.tf-hits .tf-ph').length`)}`);
      });
      await shot("5-task", theme);
      await closeFind();

      // 6. A contact's chat: every thread of it asked of the hub as one.
      await tryStep("6 chat", async () => {
        if (!chatThread) throw new Error("no channel chat in the demo");
        await go(null, { kind: "chat", channel: chatThread.origin.channel, contact: chatThread.origin.contact });
        await app.until(`!!document.querySelector('.cc .tf-open')`, 15_000);
        await press(".cc .tf-open");
        // The bar floats over the transcript's own column (Step 3 V-P1-2).
        const inCol = await app.run(`!!document.querySelector('.cc .cctr > .tf-dock .tf-bar')`);
        notes.push(`${device} ${theme}: 6 bar in transcript column ${inCol}`);
        if (!inCol) throw new Error("6 the Find bar is not in the transcript column");
        // A word the assistant said on the channel (a send) is found and stepped onto on its own line (Review 1 P1-2).
        const word = await app.run(`(() => { const b = document.querySelector('.cc .rn[data-from="assistant"] .bu'); const w = (b?.textContent ?? '').split(/[^\\p{L}]+/u).filter((x) => x.length >= 5); return w[0] ?? ''; })()`);
        await type(word || "the");
        notes.push(`${device} ${theme}: 6 "${word}" count ${await counted()}`);
        if (word) {
          const on = await app.until(`(() => { const h = CSS.highlights?.get('pill-find-current'); const r = h && [...h][0]; return r ? !!r.startContainer.parentElement?.closest('.rn[data-from="assistant"]') : false; })()`, 10_000).then(() => true, () => false);
          notes.push(`${device} ${theme}: 6 send stepped onto ${on}`);
        }
      });
      await shot("6-channel-chat", theme);
      await closeFind();
    }
  } catch (e) {
    notes.push(`${device}: ${String(e.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
