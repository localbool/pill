// Pictures and checks of step 2's "Remove plugin" behind the catalog read again (#33323; UI Quality Gate L2/L3):
//   A. refused (a channel runs on it now): the key typed and not yet checked is still in its very input once the list
//      is read again behind the refusal (M1, fields keyed by name); the question then says "Can't remove …" with the
//      reason alone and one Close, its rows touching (no gap); Close lands on Connect (returnTo). On the phone the foot
//      bar with Connect stands at the screen's foot and Remove plugin above it;
//   B. removed elsewhere while its question was open: the question closes, then step 1 opens without it, said by a
//      toast, the focus on step 1 (never on the page itself);
//   C. phone and tablet: Close after step 1's refused folded Remove under a long list brings "Attach a plugin" into
//      view as it takes the focus (M3; the kit's Confirm reads finalFocus="none", N2).
//   D. step 1's folded Remove refused for a moment (the hub's answer refused once, the plugin still listed): the
//      question keeps its lead and its action, the reason 12px under the lead (Review 2 Minor 1);
//   E. step 1's folded plugin removed elsewhere while its question was open: the question closes, said by a toast
//      "… was already removed", never "Can't remove …" (Review 2 Minor 2), the focus on "Attach a plugin".
// Desktop 1440x900 (mouse), tablet 834x1194 and phone 390x844 (touch, coarse pointer), Ink (dark) and Paper (light),
// at a pixel ratio of 2. Each picture is written to <folder> as a PNG, and with --print also to stdout between markers.
// Exits 1 on a check that fails. Needs target/release/pill-hub and the stand-in node (`npm -C ../sync run stand-in`).
// CHROME=… node test/connect-remove-shots.mjs <folder> [--print] [--only=desktop|tablet|phone] [--mode=ink|paper]

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const FIX = resolve(HERE, "../../../crates/plugin/tests/fixtures/chat");
const out = resolve(process.argv[2] ?? "shots/connect-remove");
const print = process.argv.includes("--print");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
const modeOnly = process.argv.find((a) => a.startsWith("--mode="))?.slice(7);
const modes = ["ink", "paper"].filter((m) => !modeOnly || m === modeOnly);
mkdirSync(out, { recursive: true });
const notes = [];
let failed = false;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const manifest = JSON.parse(readFileSync(join(FIX, "pill-plugin.json"), "utf8"));
const TYPED = "kt_typed_not_checked_0042";

const WZ = `document.querySelector('.asx .uw')`;
const SHEET = `document.querySelector('.u-confirm')`;
const CONNECT = `${WZ}?.querySelector('.uw-connect')`;
const KEY = `${CONNECT}?.querySelector('[data-uw-field="token"] input')`;
const REMOVE = `${CONNECT}?.querySelector('.uw-plugin-rm button')`;
const sheetButton = (words) => `[...${SHEET}.querySelectorAll('.u-sheet-f button')].find((b) => b.textContent.trim() === ${J(words)})`;
const rowOf = (name) => `[...(${WZ}?.querySelectorAll('.uw-choose .u-row') ?? [])].find((r) => r.querySelector('.u-row-n')?.textContent.trim() === ${J(name)})`;
const removeOf = (id) => `${WZ}?.querySelector(${J(`[data-uw-focus="folded-${id}"]`)})`;
const TITLE = `${SHEET}?.querySelector('.u-sheet-h > *')?.textContent.trim()`;
const SHEET_BUTTONS = `[...(${SHEET}?.querySelectorAll('.u-sheet-f button') ?? [])].map((b) => b.textContent.trim())`;
const TOASTS = `[...document.querySelectorAll('.u-toasts .u-toast-item')].map((t) => t.textContent.trim()).join(' | ')`;
const ACTIVE = `(() => { const a = document.activeElement; return a && a !== document.body ? (a.className || a.tagName) + '|' + (a.textContent || '').trim().slice(0, 40) : 'body'; })()`;
const inView = (sel) => `(() => { const r = ${sel}?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight; })()`;

function check(ok, what) {
  if (!ok) throw new Error(`check failed: ${what}`);
}

async function shot(app, name) {
  const g = await app.send("Page.captureScreenshot", { format: "png" });
  const buf = Buffer.from(g.data, "base64");
  writeFileSync(join(out, `${name}.png`), buf);
  if (print) console.log(`=== SHOT ${name}.png ${buf.length}\n${g.data}\n=== END ${name}.png`);
}

/** A copy of the chat fixture as `id` named `name`, with a key to paste and a required setting, attached by the hub's CLI. */
function attach(tmp, hub, id, name, extra = {}) {
  const dir = join(tmp, id);
  cpSync(FIX, dir, { recursive: true });
  writeFileSync(
    join(dir, "pill-plugin.json"),
    J({
      ...manifest,
      id,
      name,
      auth: [...manifest.auth, { name: "token", kind: "secret", label: "API token", required: false, hint: "From the provider's dashboard." }],
      settings: [{ name: "account", kind: "text", label: "Account name", required: true, placeholder: "acme" }],
      ...extra,
    }),
  );
  execFileSync(HUB, ["cmd", "plugin.attach", J({ kind: "channel", path: dir }), "--data", hub], { stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });
}
function hubCmd(hub, cmd, args) {
  try {
    return execFileSync(HUB, ["cmd", cmd, J(args), "--data", hub], { stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });
  } catch (e) {
    throw new Error(`${cmd} ${J(args)}: ${String(e.stderr ?? "").trim().slice(0, 300) || String(e.stdout ?? "").trim().slice(0, 300) || e.message}`);
  }
}

/**
 * The page loaded again at Add a channel: a `go()` to the address already shown moves nothing (the wizard would stay
 * where the last scenario left it), and the catalog is read as the wizard opens.
 */
async function freshAdd(app, mode, touch) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 30_000);
  if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
  await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "lines", add: true } })`);
}

/** Step 1 afresh, then the service named `name` opened at step 2, its key typed (never checked) and a setting filled. */
async function openStep2(app, name, mode, touch) {
  await freshAdd(app, mode, touch);
  await app.until(`!!${rowOf(name)}`, 30_000);
  await app.run(`${rowOf(name)}.click()`);
  await app.until(`!!${KEY} && !!${REMOVE}`, 15_000);
  await app.run(`(() => { const set = (i, v) => { i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); }; const k = ${KEY}; set(k, ${J(TYPED)}); k.__mark = 'kept'; const a = ${CONNECT}.querySelector('[data-uw-field="account"] input'); if (a) set(a, 'acme'); })()`);
  await wait(300);
}

const tmp = mkdtempSync(join(tmpdir(), "pill-connect-remove-"));
for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
].filter(([d]) => !only || d === only)) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, hover: !touch, plugins: true, scale: 2 });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: device === "phone" });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const rows = JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind: "plugin" }), "--data", app.hub]).toString()).result.map((r) => r.row);
    const shipped = rows.find((p) => (!p.kind || p.kind === "channel") && p.source?.kind === "built_in");
    // C, D and E copy a built-in channel plugin: none listed fails here, never a silent "n/a" that reads as a pass.
    check(shipped, `${device}: a built-in channel plugin is listed for C, D and E (${J(rows.map((r) => r.id))})`);
    for (const mode of modes) {
      const tag = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      const refused = { id: `dev.test.kite-${mode}`, name: mode === "ink" ? "Kite Chat" : "Wren Chat" };
      const elsewhere = { id: `dev.test.lark-${mode}`, name: mode === "ink" ? "Lark Chat" : "Finch Chat" };
      attach(tmp, app.hub, refused.id, refused.name);
      attach(tmp, app.hub, elsewhere.id, elsewhere.name);

      // A. Refused: the typed key stays in its input; the question says why alone, and Close lands on Connect.
      await openStep2(app, refused.name, mode, touch);
      let footAt = "n/a";
      if (device === "phone") {
        // The foot bar ends the screen on a short step, Remove plugin above it, never under it.
        const box = await app.run(`(() => { const f = ${CONNECT}.querySelector('.u-phone-foot').getBoundingClientRect(); const r = ${REMOVE}.getBoundingClientRect(); return JSON.stringify({ footTop: Math.round(f.top), footBottom: Math.round(f.bottom), rmBottom: Math.round(r.bottom), vh: innerHeight }); })()`);
        const b = JSON.parse(box);
        // Each link from the foot bar up to the page's body: what it is drawn as and how tall, said when it fails.
        const chain = await app.run(`(() => { const out = []; for (let e = ${CONNECT}.querySelector('.u-phone-foot'); e && !e.matches('main, body'); e = e.parentElement) { const cs = getComputedStyle(e); out.push((e.className || e.tagName).toString().split(' ')[0] + ':' + cs.display + ':' + Math.round(e.getBoundingClientRect().height) + (cs.flexGrow !== '0' ? ':g' + cs.flexGrow : '')); } return out.join(' < '); })()`);
        check(b.footBottom >= b.vh - 2, `${tag}: the foot bar stands at the screen's foot (${box}; ${chain})`);
        check(b.rmBottom <= b.footTop, `${tag}: Remove plugin above the foot bar (${box})`);
        footAt = box;
      }
      await shot(app, `${tag}-a1-step2-typed`);
      await app.run(`${REMOVE}.click()`);
      await app.until(`!!${SHEET}`, 10_000);
      await wait(400);
      const gap = await app.run(`getComputedStyle(${SHEET}).rowGap`);
      check(gap === "0px" || gap === "normal", `${tag}: the question's rows touch (row-gap ${gap})`);
      await shot(app, `${tag}-a2-confirm`);
      hubCmd(app.hub, "channel.add", { name: `${refused.name} line`, plugin: refused.id, assistant: true, settings: { account: "acme" } });
      await app.run(`${sheetButton("Remove plugin")}.click()`);
      await app.until(`!!${SHEET}?.querySelector('.u-note.fault[role=alert]')?.textContent.trim()`, 15_000);
      // The list read behind the refusal lands: the plugin runs a channel now, so its Remove goes.
      await app.until(`!${REMOVE}`, 15_000);
      await wait(500);
      const why = await app.run(`${SHEET}.querySelector('.u-note.fault')?.textContent.trim()`);
      const keyKept = await app.run(`${KEY}?.value === ${J(TYPED)} && ${KEY}?.__mark === 'kept'`);
      check(keyKept, `${tag}: the key typed is still in the same input after the list was read again`);
      // Refused for good: "Can't remove …", the reason alone (no lead), one Close holding the focus.
      const title = await app.run(TITLE);
      const buttons = await app.run(SHEET_BUTTONS);
      check(title === `Can't remove ${refused.name}`, `${tag}: the blocked question's title (${title})`);
      check(J(buttons) === J(["Close"]), `${tag}: only Close (${J(buttons)})`);
      check(!(await app.run(`!!${SHEET}.querySelector('.u-sheet-d')`)), `${tag}: no lead beside the reason`);
      await app.until(`document.activeElement === ${sheetButton("Close")}`, 3_000);
      await shot(app, `${tag}-a3-confirm-refused`);
      await app.run(`${sheetButton("Close")}.click()`);
      await app.until(`!${SHEET}`, 10_000);
      await wait(600);
      const onConnect = await app.run(`document.activeElement === ${CONNECT}?.querySelector('.uw-go')`);
      const activeA = await app.run(ACTIVE);
      check(onConnect, `${tag}: Close behind the refusal lands on Connect (focus: ${activeA})`);
      check(await app.run(`${KEY}?.value === ${J(TYPED)}`), `${tag}: the key typed survives the question closing`);
      await shot(app, `${tag}-a4-cancel-on-connect`);

      // B. Removed elsewhere while its question was open: the question closes, step 1 opens without it.
      await openStep2(app, elsewhere.name, mode, touch);
      await app.run(`${REMOVE}.click()`);
      await app.until(`!!${SHEET}`, 10_000);
      await wait(300);
      hubCmd(app.hub, "plugin.remove", { plugin: elsewhere.id });
      await app.run(`${sheetButton("Remove plugin")}.click()`);
      await app.until(`!${SHEET} && !${CONNECT} && !!${WZ}?.querySelector('.uw-choose')`, 15_000);
      await wait(600);
      // Said either way: the hub removed it now, or it was already gone.
      const toldB = await app.run(TOASTS);
      check(toldB.includes(`${elsewhere.name} was already removed`) || toldB.includes(`${elsewhere.name} removed`), `${tag}: a toast says it is gone (${toldB})`);
      const listed = await app.run(`!!${rowOf(elsewhere.name)}`);
      check(!listed, `${tag}: step 1 lists no plugin removed elsewhere`);
      const activeB = await app.run(ACTIVE);
      check(activeB !== "body", `${tag}: the focus lands on step 1, never on the page itself`);
      await shot(app, `${tag}-b1-step1-after-gone`);

      // C. A long folded list on a touch screen: Cancel after a refused folded Remove brings "Attach a plugin" into view.
      let attachRow = "n/a";
      if (touch) {
        // Enough copies on the phone that the list runs well past one screen (each folded row about 56px).
        const ids = Array.from({ length: device === "phone" ? 16 : 6 }, (_, n) => `dev.test.fold-${mode}-${n}`);
        for (const [n, id] of ids.entries()) attach(tmp, app.hub, id, shipped.name, { version: `0.${n + 2}.0`, auth: manifest.auth, settings: [] });
        await freshAdd(app, mode, touch);
        await app.until(`!!${removeOf(ids[ids.length - 1])}`, 30_000);
        // The list's foot: the page's own scroller (`.u-body` on a touch screen, else the window) taken to its end,
        // and the folded copy drawn last there is the one removed.
        await app.run(`(() => { const r = ${WZ}.querySelector('[data-uw-focus="attach-row"]'); let sc = r?.parentElement; while (sc && !(sc.scrollHeight > sc.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement; if (sc) sc.scrollTop = sc.scrollHeight; else scrollTo(0, document.body.scrollHeight); })()`);
        const last = await app.run(`[...${WZ}.querySelectorAll('[data-uw-focus^="folded-"]')].at(-1).getAttribute('data-uw-focus').slice(7)`);
        await wait(300);
        // Off-screen first where the screen is short enough (the phone); a tall tablet may show it already.
        const offAtFirst = !(await app.run(inView(`${WZ}.querySelector('[data-uw-focus="attach-row"]')`)));
        // Where the row and the list are, and what scrolls them: said in the notes, the picture taken.
        const where = await app.run(`(() => { const r = ${WZ}.querySelector('[data-uw-focus="attach-row"]'); const l = ${removeOf(last)}; const box = (e) => { const b = e?.getBoundingClientRect(); return b ? [Math.round(b.top), Math.round(b.bottom), Math.round(b.height)] : null; }; let sc = r?.parentElement; while (sc && !(sc.scrollHeight > sc.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement; return JSON.stringify({ row: box(r), last: box(l), vh: innerHeight, sy: Math.round(scrollY), scroller: sc ? (sc.className || sc.tagName) + ' top=' + Math.round(sc.scrollTop) + ' h=' + sc.clientHeight + '/' + sc.scrollHeight : 'window', folded: ${WZ}.querySelectorAll('.uw-folded-row').length }); })()`);
        await shot(app, `${tag}-c0-before-remove`);
        if (device === "phone") check(offAtFirst, `${tag}: Attach a plugin starts off-screen (${where})`);
        await app.run(`${removeOf(last)}.click()`);
        await app.until(`!!${SHEET}`, 10_000);
        hubCmd(app.hub, "channel.add", { name: `Fold ${mode}`, plugin: last, assistant: true });
        await app.run(`${sheetButton("Remove plugin")}.click()`);
        await app.until(`!!${SHEET}?.querySelector('.u-note.fault[role=alert]')?.textContent.trim() && !${removeOf(last)}`, 15_000);
        await wait(300);
        const foldTitle = await app.run(TITLE);
        check(foldTitle?.startsWith("Can't remove ") && J(await app.run(SHEET_BUTTONS)) === J(["Close"]), `${tag}: the folded refusal is blocked too (${foldTitle})`);
        await shot(app, `${tag}-c0b-folded-refused`);
        await app.run(`${sheetButton("Close")}.click()`);
        await app.until(`!${SHEET}`, 10_000);
        await wait(800);
        const focused = await app.run(`document.activeElement === ${WZ}.querySelector('[data-uw-focus="attach-row"]')`);
        const seen = await app.run(inView(`${WZ}.querySelector('[data-uw-focus="attach-row"]')`));
        check(focused && seen, `${tag}: Attach a plugin has the focus (${focused}) and is in view (${seen})`);
        attachRow = `focused+in-view (off-screen first: ${offAtFirst}; ${where})`;
        await shot(app, `${tag}-c1-attach-row-in-view`);
      }
      // D and E: step 1's folded Remove, a copy of the shipped plugin attached by hand under its name (every device).
      let transient = "n/a";
      let goneFolded = "n/a";
      {
        const blip = `dev.test.fold-d-${mode}`;
        const lost = `dev.test.fold-e-${mode}`;
        attach(tmp, app.hub, blip, shipped.name, { version: "9.1.0", auth: manifest.auth, settings: [] });
        attach(tmp, app.hub, lost, shipped.name, { version: "9.2.0", auth: manifest.auth, settings: [] });

        // D. Refused once by the hub for a moment: the plugin still listed, the question keeps its lead and action.
        await freshAdd(app, mode, touch);
        await app.until(`!!${removeOf(blip)}`, 30_000);
        await app.run(`${removeOf(blip)}.scrollIntoView({ block: "center" })`);
        await app.run(`${removeOf(blip)}.click()`);
        await app.until(`!!${SHEET}`, 10_000);
        await wait(300);
        // The next plugin.remove answered as a hub out a moment would answer it; every other command untouched.
        await app.run(`(() => { const p = __pill.the(); const real = p.send; p.send = function (name, args, opts) { if (name === "plugin.remove" && !window.__blipped) { window.__blipped = true; return { answer: Promise.resolve({ ok: false, reason: "the hub did not answer in time" }) }; } return real.call(this, name, args, opts); }; window.__unblip = () => { p.send = real; }; })()`);
        await app.run(`${sheetButton("Remove plugin")}.click()`);
        await app.until(`!!${SHEET}?.querySelector('.u-note.fault[role=alert]')?.textContent.trim()`, 15_000);
        await wait(600);
        await app.run(`window.__unblip()`);
        const dTitle = await app.run(TITLE);
        const dButtons = await app.run(SHEET_BUTTONS);
        check(dTitle?.startsWith("Remove ") && dTitle.endsWith("?"), `${tag}: the transient refusal keeps its question (${dTitle})`);
        check(J(dButtons) === J(["Cancel", "Remove plugin"]), `${tag}: the transient refusal keeps its action (${J(dButtons)})`);
        const lead = await app.run(`${SHEET}.querySelector('.u-sheet-d')?.textContent.trim() ?? ""`);
        check(!!lead, `${tag}: the lead stays beside the reason`);
        const leadGap = await app.run(`(() => { const d = ${SHEET}.querySelector('.u-sheet-d').getBoundingClientRect(); const n = ${SHEET}.querySelector('.u-note.fault').getBoundingClientRect(); return Math.round((n.top - d.bottom) * 10) / 10; })()`);
        check(Math.abs(leadGap - 12) <= 0.5, `${tag}: the reason 12px under the lead (${leadGap}px)`);
        transient = `title=${J(dTitle)} buttons=${J(dButtons)} lead->why=${leadGap}px`;
        await shot(app, `${tag}-d1-folded-transient-refused`);
        await app.run(`${sheetButton("Cancel")}.click()`);
        await app.until(`!${SHEET}`, 10_000);
        await wait(400);

        // E. Removed elsewhere while its question was open: closed with "… was already removed", never "Can't remove".
        await app.until(`!!${removeOf(lost)}`, 15_000);
        await app.run(`${removeOf(lost)}.scrollIntoView({ block: "center" })`);
        await app.run(`${removeOf(lost)}.click()`);
        await app.until(`!!${SHEET}`, 10_000);
        await wait(300);
        const eName = (await app.run(TITLE)).replace(/^Remove /, "").replace(/\?$/, "");
        hubCmd(app.hub, "plugin.remove", { plugin: lost });
        await app.run(`(() => { window.__eTitles = []; const seen = () => { const t = ${TITLE}; if (t && !window.__eTitles.includes(t)) window.__eTitles.push(t); }; window.__eWatch = new MutationObserver(seen); window.__eWatch.observe(document.body, { subtree: true, childList: true, characterData: true }); })()`);
        await app.run(`${sheetButton("Remove plugin")}.click()`);
        await app.until(`!${SHEET} && !${removeOf(lost)}`, 15_000);
        await wait(600);
        const eTitles = await app.run(`(window.__eWatch.disconnect(), window.__eTitles)`);
        check(!eTitles.some((t) => t.startsWith("Can't remove")), `${tag}: never "Can't remove" for a plugin removed elsewhere (${J(eTitles)})`);
        const toldE = await app.run(TOASTS);
        check(toldE.includes(`${eName} was already removed`), `${tag}: the toast says it was already removed (${toldE})`);
        const eFocus = await app.until(`document.activeElement === ${WZ}.querySelector('[data-uw-focus="attach-row"]')`, 3_000).then(() => true, () => false);
        check(eFocus, `${tag}: the focus on Attach a plugin (${await app.run(ACTIVE)})`);
        goneFolded = `toast=${J(toldE)} focus=attach-row`;
        await shot(app, `${tag}-e1-folded-gone-elsewhere`);
        hubCmd(app.hub, "plugin.remove", { plugin: blip });
      }
      notes.push(`${tag}: A keyKept=${keyKept} gap=${gap} title=${J(title)} buttons=${J(buttons)} why=${J(why)} close->${activeA} foot=${footAt} | B gone->step1 focus=${activeB} toast=${J(toldB)} | C attach-row=${attachRow} | D ${transient} | E ${goneFolded}`);
    }
  } catch (e) {
    failed = true;
    notes.push(`${device}: ${String(e.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}
rmSync(tmp, { recursive: true, force: true });
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
if (failed) process.exit(1);
