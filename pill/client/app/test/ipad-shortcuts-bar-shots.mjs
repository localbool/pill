// Pictures of an iPad's Shortcuts Bar and the composer (waves/active #30300: "on iPad, something in the clipboard
// pushes the composer down out of the screen") for the UI quality gate's Layer 3 pack (engineering/ui-quality-gate),
// each checked as it is taken, Ink (dark) and Paper (light):
// - Desktop 1440x900 (a mouse): a thread's composer focused, nothing written on the root, the composer on screen;
// - iPad upright 834x1194 (a finger, its 20px home indicator): the composer focused with an empty clipboard (no bar),
//   with the Shortcuts Bar (55px) as Safari and a home-screen app have it (the visual viewport 55px short) and as the
//   native app says it (`keyboard.onInset`, the viewport unchanged), and with the full keyboard (336px): the composer's
//   form ends at or above the bar's (or the keys') top, `data-u-kb-bar` (not `data-u-kb`) for the bar, and the home
//   indicator's 20px folded into the gutter under it (16, not 36);
// - iPad on its side 1194x834: the Shortcuts Bar with the thread's Terminal open (no foot, the composer above the bar);
// - phone 390x844 (a finger, its 34px home indicator): the full keyboard (336px) and Safari's 44px toolbar, which
//   never takes the dock away (`data-u-kb` off).
// itm_01MA75243CX1CJWZJY3KXN3AKV (#30300 Review 1 residuals): on the iPad upright, a 69pt bar hovering 20pt over the
// foot as the native app says it (89px, `bar: true`: still `data-u-kb-bar="native"`, M3) and a centred sheet standing in
// what the bar leaves (M5); on the phone, a hardware keyboard's bar said by the native app takes the dock away (M4).
// A grey band stands for the bar or the keys, drawn over everything. Every check goes to notes.txt (FAIL lines first)
// and the console; the script exits 1 on a FAIL or a scene it could not reach. A small JPEG of each goes in jpg/.
//
//   CHROME=… node test/ipad-shortcuts-bar-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/ipad-shortcuts-bar");
mkdirSync(join(out, "jpg"), { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const missed = [];
let taken = 0;

/** The Shortcuts Bar's height (iPadOS 18/26 with a keyboard's case: 44-69pt, 55 typical). */
const BAR = 55;
/** The full on-screen keyboard. */
const KEYS = 336;
/** Safari's bottom toolbar on a phone: never the keyboard. */
const TOOLBAR = 44;
/** iPadOS's Shortcuts Bar hovering over the foot (69pt bar + 20pt gap): what the native app says, past the 80px floor. */
const HOVER = 89;
/**
 * A centred sheet open, as tall as its words, its field focused: `dialog` a `<dialog class="u-sheet">` around its
 * `.u-sheet-in`, `kit` the kit's own (`kit/Sheet.tsx`: one fixed `.u-sheet.u-sheet-in`, centred by its `top`).
 */
const SHEET = (kind) => `(() => {
  const body = '<div class="u-sheet-h"><h2>Rename</h2></div><div class="u-sheet-b"><input class="u-input" value="A centred sheet"></div>';
  let d = document.getElementById('sim-sheet');
  if (!d) {
    if (${J(kind)} === 'dialog') {
      d = document.createElement('dialog'); d.className = 'u-sheet';
      d.innerHTML = '<div class="u-sheet-in u-kit u-on-panel">' + body + '</div>';
    } else {
      d = document.createElement('div'); d.className = 'u-sheet u-sheet-in u-kit u-on-panel'; d.setAttribute('role', 'dialog');
      d.innerHTML = body;
    }
    d.id = 'sim-sheet';
    document.body.append(d);
  }
  if (d.showModal && !d.open) d.showModal();
  d.querySelector('input').focus();
  return true;
})()`;
const SHEET_FIT = `(() => {
  const d = document.getElementById('sim-sheet');
  const i = d?.matches('.u-sheet-in') ? d : d?.querySelector('.u-sheet-in');
  if (!d || !i) return null;
  const a = d.getBoundingClientRect(), b = i.getBoundingClientRect();
  return { top: Math.round(a.top), bottom: Math.round(a.bottom), inTop: Math.round(b.top), inBottom: Math.round(b.bottom), bar: document.documentElement.dataset.uKbBar ?? null };
})()`;
const closeSheet = `(() => { const d = document.getElementById('sim-sheet'); if (d) { d.close?.(); d.remove(); } return true; })()`;

/** A grey band `h` px tall at the window's foot, over everything (a manual popover), labelled `label`. */
const band = (h, label) => `(() => {
  let k = document.getElementById('sim-kb');
  if (!k) { k = document.createElement('div'); k.id = 'sim-kb'; k.setAttribute('popover', 'manual'); document.body.append(k); }
  k.textContent = ${J(label)};
  k.style.cssText = 'position:fixed;inset:auto 0 0 0;width:100%;height:${h}px;margin:0;padding:0;border:0;background:repeating-linear-gradient(180deg,#9a9da3 0 1px,#cfd2d7 1px 54px);opacity:.94;display:grid;place-items:center;font:600 13px system-ui;color:#2a2b2e;pointer-events:none';
  if (k.matches(':popover-open')) k.hidePopover();
  k.showPopover();
  return true;
})()`;
/** The visual viewport `h` tall (Safari, a home-screen app), said with its resize. */
const viewport = (h) => `(Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => ${h} }), visualViewport.dispatchEvent(new Event('resize')), true)`;
/** Everything put back: the viewport whole, no native keys, no band, no focus. */
const reset = `(() => {
  delete visualViewport.height;
  window.__pillKeyboardInset?.(0, { duration: 0 });
  visualViewport.dispatchEvent(new Event('resize'));
  const k = document.getElementById('sim-kb');
  if (k) { if (k.matches(':popover-open')) k.hidePopover(); k.remove(); }
  document.activeElement?.blur?.();
  return true;
})()`;
/** The composer against the window: its form's foot, its band's foot and padding, the root's heights and marks. */
const FIT = `(() => {
  const th = document.querySelector('.app.r27>.th');
  const c = th?.querySelector(':scope>.cmp');
  const f = c?.querySelector('.comp');
  if (!c || !f) return null;
  const d = document.documentElement;
  const dock = document.querySelector('.u-dock');
  return {
    comp: Math.round(f.getBoundingClientRect().bottom),
    compTop: Math.round(f.getBoundingClientRect().top),
    cmp: Math.round(c.getBoundingClientRect().bottom),
    pb: parseFloat(getComputedStyle(c).paddingBottom),
    appH: d.style.getPropertyValue('--app-h'),
    kb: d.style.getPropertyValue('--kb'),
    top: d.style.getPropertyValue('--vv-top'),
    uKb: d.hasAttribute('data-u-kb'),
    bar: d.hasAttribute('data-u-kb-bar'),
    term: !!th.querySelector(':scope>.term'),
    dock: dock ? getComputedStyle(dock).display !== 'none' : null,
    H: innerHeight,
  };
})()`;
const focusComposer = `(() => { const f = document.querySelector('.app.r27>.th form.comp .rte [contenteditable], .app.r27>.th form.comp .rte'); if (!f) return false; f.focus(); return true; })()`;
const safeArea = (app, bottom) => app.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, left: 0, right: 0, bottom, bottomMax: bottom } });
const openTerminal = async (app) => {
  await app.run(`document.querySelector('.app.r27>.th>.thh [aria-label=More]').click()`);
  await app.until(`[...document.querySelectorAll('[data-slot=menu-content]:popover-open .mi')].some((m) => m.textContent.trim() === 'Terminal')`, 8_000);
  await app.run(`[...document.querySelectorAll('[data-slot=menu-content]:popover-open .mi')].find((m) => m.textContent.trim() === 'Terminal').click()`);
  await app.until(`!!document.querySelector('.app.r27>.th>.term')`, 8_000);
  await wait(300);
};

for (const [device, width, height, finger, safe] of [
  ["desktop", 1440, 900, false, 0],
  ["ipad-portrait", 834, 1194, true, 20],
  ["ipad-landscape", 1194, 834, true, 20],
  ["phone", 390, 844, true, 34],
]) {
  const app = await openApp({ width, height, hover: !finger });
  const check = (what, ok, got) => checks.push(`${ok ? "PASS" : "FAIL"} ${device}: ${what}${ok ? "" : ` (got ${J(got)})`}`);
  const shot = async (name) => {
    await wait(350);
    await app.shot(join(out, `${name}.png`));
    const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 45, clip: { x: 0, y: 0, width, height, scale: 0.5 } });
    writeFileSync(join(out, "jpg", `${name}.jpg`), Buffer.from(g.data, "base64"));
    taken++;
  };
  const scene = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      missed.push(`${device}: ${what}: ${String(e.message ?? e).slice(0, 300)}`);
    } finally {
      await app.run(reset).catch(() => null);
      await app.until(`!document.documentElement.style.getPropertyValue('--app-h')`, 5_000).catch(() => null);
      await wait(300);
    }
  };
  try {
    if (finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const m = (n, v) => ({ name: n, value: v });
      await app.send("Emulation.setEmulatedMedia", { features: [m("hover", "none"), m("pointer", "coarse"), m("any-hover", "none"), m("any-pointer", "coarse")] });
    }
    if (safe) await safeArea(app, safe);
    const thread = app.world.threads.find((t) => t) ?? null;
    const threadId = typeof thread === "string" ? thread : thread?.id;
    for (const mode of ["ink", "paper"]) {
      const theme = mode === "ink" ? "dark" : "light";
      const tag = `${device}-${width}x${height}${finger ? "-coarse" : ""}-${theme}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`document.documentElement.dataset.mode === ${J(mode)} && typeof __pill !== 'undefined' && !!document.querySelector('.col, .app')`, 30_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      const openThread = async () => {
        await app.run(`__pill.go({ project: __pill.the().row('thread', ${J(threadId)})?.project ?? null, screen: { kind: "thread", id: ${J(threadId)} } })`);
        await app.until(`!!document.querySelector('.app.r27>.th form.comp .rte')`, 20_000);
        await app.run(`(() => { const m = document.querySelector('.app.r27>.th>.msgs'); if (m) m.scrollTop = m.scrollHeight; return true; })()`);
      };
      /** The composer focused, `up` run, and the root settled on `ready`; then `fn` with the fit. */
      const typing = async (up, ready, fn) => {
        await openThread();
        await app.run(focusComposer);
        await wait(200);
        if (up) await app.run(up);
        await app.until(ready, 5_000);
        await app.until(`!document.getAnimations().some((a) => a.id === 'pill-kb' && a.playState === 'running')`, 3_000).catch(() => null);
        await wait(250);
        await fn(await app.run(FIT));
      };
      const isBar = (h) => `document.documentElement.hasAttribute('data-u-kb-bar') && document.documentElement.style.getPropertyValue('--app-h') === '${h}px'`;
      const isKeys = (h) => `document.documentElement.hasAttribute('data-u-kb') && document.documentElement.style.getPropertyValue('--app-h') === '${h}px'`;

      if (device === "desktop") {
        await scene("the composer focused (no keyboard)", async () => {
          await typing(null, `document.activeElement !== document.body`, async (f) => {
            check(`${theme} focused: nothing on the root`, !!f && !f.appH && !f.kb && !f.top && !f.uKb && !f.bar, f);
            check(`${theme} focused: the composer on screen`, !!f && f.comp <= height && f.cmp <= height + 0.5, f);
            await shot(`${tag}-composer-focused`);
          });
        });
        continue;
      }

      if (device === "ipad-portrait") {
        await scene("an empty clipboard: no bar", async () => {
          await typing(null, `document.activeElement !== document.body`, async (f) => {
            check(`${theme} empty clipboard: no bar, nothing on the root`, !!f && !f.bar && !f.uKb && !f.appH, f);
            check(`${theme} empty clipboard: the gutter and the home indicator under the composer (36)`, !!f && f.pb === 16 + safe, f);
            check(`${theme} empty clipboard: the composer on screen`, !!f && f.cmp <= height + 0.5, f);
            await shot(`${tag}-empty-clipboard-0px`);
          });
        });
        for (const [how, up] of [
          ["safari", `(${viewport(height - BAR)}, ${band(BAR, "Shortcuts Bar (simulated, Safari / PWA)")})`],
          ["native", `(window.__pillKeyboardInset(${BAR}, { duration: 0 }), ${band(BAR, "Shortcuts Bar (simulated, native app)")})`],
        ]) {
          await scene(`the Shortcuts Bar (${how})`, async () => {
            await typing(up, isBar(height - BAR), async (f) => {
              check(`${theme} bar ${how}: data-u-kb-bar, not data-u-kb`, !!f && f.bar && !f.uKb, f);
              check(`${theme} bar ${how}: --kb ${BAR}px, no pan`, !!f && f.kb === `${BAR}px` && !f.top, f);
              check(`${theme} bar ${how}: the composer above the bar (form foot <= ${height - BAR})`, !!f && f.comp <= height - BAR + 0.5 && f.compTop >= 0, f);
              check(`${theme} bar ${how}: the home indicator folded into the gutter (16, not 36)`, !!f && f.pb === 16, f);
              await shot(`${tag}-shortcuts-bar-${BAR}px-${how}`);
            });
          });
        }
        await scene("the full keyboard", async () => {
          await typing(`(${viewport(height - KEYS)}, ${band(KEYS, "keyboard (simulated)")})`, isKeys(height - KEYS), async (f) => {
            check(`${theme} keyboard: data-u-kb, no bar`, !!f && f.uKb && !f.bar, f);
            check(`${theme} keyboard: the composer above the keys (form foot <= ${height - KEYS})`, !!f && f.comp <= height - KEYS + 0.5, f);
            await shot(`${tag}-keyboard-${KEYS}px`);
          });
        });
        await scene("a Shortcuts Bar hovering over the foot (native, M3)", async () => {
          await typing(`(window.__pillKeyboardInset(${HOVER}, { duration: 0, bar: true }), ${band(HOVER, "Shortcuts Bar hovering 20pt (simulated, native app)")})`, isBar(height - HOVER), async (f) => {
            const mark = await app.run(`document.documentElement.dataset.uKbBar ?? null`);
            check(`${theme} hovering bar: data-u-kb-bar="native", not data-u-kb (${HOVER}px > 80)`, !!f && f.bar && !f.uKb && mark === "native", { ...f, mark });
            check(`${theme} hovering bar: the composer above the bar and its gap (form foot <= ${height - HOVER})`, !!f && f.comp <= height - HOVER + 0.5 && f.compTop >= 0, f);
            check(`${theme} hovering bar: the gutter alone (16)`, !!f && f.pb === 16, f);
            await shot(`${tag}-shortcuts-bar-hovering-${HOVER}px-native`);
          });
        });
        for (const kind of ["dialog", "kit"]) {
          await scene(`a centred ${kind} sheet over the Shortcuts Bar (M5)`, async () => {
            await openThread();
            await app.run(SHEET(kind));
            await wait(200);
            await app.run(`(${viewport(height - BAR)}, ${band(BAR, "Shortcuts Bar (simulated, Safari / PWA)")})`);
            await app.until(isBar(height - BAR), 5_000);
            await wait(400);
            const g = await app.run(SHEET_FIT);
            if (kind === "dialog") check(`${theme} ${kind} sheet + bar: its window ends at the bar (bottom ${height - BAR})`, !!g && g.top === 0 && g.bottom === height - BAR, g);
            check(`${theme} ${kind} sheet + bar: centred in what the bar leaves, wholly above it`, !!g && g.inBottom <= height - BAR && g.inTop >= 0 && Math.abs((g.inTop + g.inBottom) / 2 - (height - BAR) / 2) <= 2, g);
            await shot(`${tag}-${kind}-sheet-shortcuts-bar-${BAR}px`);
            await app.run(closeSheet);
          });
        }
        continue;
      }

      if (device === "ipad-landscape") {
        await scene("the Shortcuts Bar with the Terminal open", async () => {
          await openThread();
          await openTerminal(app);
          await typing(`(${viewport(height - BAR)}, ${band(BAR, "Shortcuts Bar (simulated)")})`, isBar(height - BAR), async (f) => {
            check(`${theme} bar + Terminal: data-u-kb-bar, the Terminal open`, !!f && f.bar && !f.uKb && f.term, f);
            check(`${theme} bar + Terminal: no foot under the composer`, !!f && f.pb === 0, f);
            check(`${theme} bar + Terminal: the composer above the bar (form foot <= ${height - BAR})`, !!f && f.comp <= height - BAR + 0.5 && f.compTop >= 0, f);
            await shot(`${tag}-shortcuts-bar-${BAR}px-terminal`);
          });
          await app.run(`document.querySelector('.term button[aria-label="Close the terminal"]')?.click(); true`);
        });
        await scene("the Shortcuts Bar (native)", async () => {
          await typing(`(window.__pillKeyboardInset(${BAR}, { duration: 0 }), ${band(BAR, "Shortcuts Bar (simulated, native app)")})`, isBar(height - BAR), async (f) => {
            check(`${theme} bar native: the composer above the bar`, !!f && f.bar && f.comp <= height - BAR + 0.5, f);
            check(`${theme} bar native: the gutter alone (16)`, !!f && f.pb === 16, f);
            await shot(`${tag}-shortcuts-bar-${BAR}px-native`);
          });
        });
        continue;
      }

      // The phone.
      await scene("the full keyboard", async () => {
        await typing(`(${viewport(height - KEYS)}, ${band(KEYS, "keyboard (simulated)")})`, isKeys(height - KEYS), async (f) => {
          check(`${theme} keyboard: data-u-kb, no bar`, !!f && f.uKb && !f.bar, f);
          check(`${theme} keyboard: the composer above the keys (form foot <= ${height - KEYS})`, !!f && f.comp <= height - KEYS + 0.5, f);
          check(`${theme} keyboard: the dock away`, !!f && f.dock !== true, f);
          await shot(`${tag}-keyboard-${KEYS}px`);
        });
      });
      await scene("Safari's 44px toolbar", async () => {
        await typing(`(${viewport(height - TOOLBAR)}, ${band(TOOLBAR, "toolbar (simulated)")})`, `document.documentElement.style.getPropertyValue('--app-h') === '${height - TOOLBAR}px'`, async (f) => {
          check(`${theme} toolbar: no data-u-kb (the dock stays)`, !!f && !f.uKb, f);
          check(`${theme} toolbar: the composer above the toolbar`, !!f && f.comp <= height - TOOLBAR + 0.5, f);
          await shot(`${tag}-toolbar-${TOOLBAR}px`);
        });
        // Home, where the dock is: still drawn with the toolbar's 44px gone.
        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        await wait(600);
        const dock = await app.run(`(() => { const d = document.querySelector('.u-dock'); return d ? getComputedStyle(d).display !== 'none' : null; })()`);
        check(`${theme} toolbar: the dock drawn on Home`, dock !== false, dock);
        await shot(`${tag}-toolbar-${TOOLBAR}px-home`);
      });
      await scene("a hardware keyboard's bar said by the native app (M4)", async () => {
        await typing(`(window.__pillKeyboardInset(${BAR}, { duration: 0, bar: true }), ${band(BAR, "keyboard bar (simulated, native app)")})`, isBar(height - BAR), async (f) => {
          check(`${theme} native bar: data-u-kb-bar, no data-u-kb`, !!f && f.bar && !f.uKb, f);
          check(`${theme} native bar: the composer above the bar`, !!f && f.comp <= height - BAR + 0.5, f);
          await shot(`${tag}-native-bar-${BAR}px`);
        });
        // Home, where the dock is: a field focused there (the bar is shown only for one), the dock drawn; the native
        // app's bar said, the dock steps aside, as for the keys.
        await app.run(reset);
        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        await wait(600);
        const DOCK = `(() => { const d = document.querySelector('.u-dock'); const r = document.documentElement; return { dock: d ? getComputedStyle(d).display !== 'none' : null, mark: r.dataset.uKbBar ?? null, safe: getComputedStyle(r).getPropertyValue('--u-safe-b').trim(), room: getComputedStyle(r).getPropertyValue('--u-dock').trim() }; })()`;
        await app.run(`(() => { let i = document.getElementById('sim-field'); if (!i) { i = document.createElement('input'); i.id = 'sim-field'; i.style.cssText = 'position:fixed;top:120px;left:16px;width:200px'; document.body.append(i); } i.focus(); return true; })()`);
        await wait(700);
        const before = await app.run(DOCK);
        check(`${theme} native bar: a field focused on Home, no bar: the dock drawn`, before.dock === true && before.mark === null, before);
        await app.run(`(window.__pillKeyboardInset(${BAR}, { duration: 0, bar: true }), ${band(BAR, "keyboard bar (simulated, native app)")})`);
        await app.until(`document.documentElement.dataset.uKbBar === 'native'`, 5_000);
        await wait(300);
        const st = await app.run(DOCK);
        check(`${theme} native bar: the dock away on Home, its room 0`, st.mark === "native" && st.dock !== true && st.room === "0px" && st.safe === "0px", st);
        await shot(`${tag}-native-bar-${BAR}px-home`);
        await app.run(`document.getElementById('sim-field')?.remove(); true`);
      });
    }
  } catch (e) {
    missed.push(`${device}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

const fails = checks.filter((c) => c.startsWith("FAIL"));
const notes = [...fails, ...missed.map((m) => `MISSED ${m}`), ...checks.filter((c) => !c.startsWith("FAIL")), `${taken} pictures`].join("\n");
writeFileSync(join(out, "notes.txt"), notes + "\n");
console.log(notes);
process.exit(fails.length || missed.length ? 1 : 0);
