// Pictures of the Files reader's trouble for looking at by eye (the 4-layer UI gate's layer 3; #17680, #17708): what
// the reader says when a file did not open, with its Try again and its Back, in a folder whose name runs past 45
// characters so Back's words have to end in an ellipsis. The desktop (1440 by 900, a mouse; the reader beside the
// list) and a tablet (834 by 1194, a finger) with this device offline: "You're offline", Try again and Back. A phone
// (390 by 844, a finger) with the file gone: "File not found" and Back alone, and offline as well. Dark and Light.
//
// Offline is stood in on the page's own hub reads (`__pill.the()`): the file's stream ticket and its pieces answer
// "offline", as `sync` does with the line down. Gone is the file removed after its row has the focus, then Enter, as a person
// meets it.
//
//   CHROME=… node test/files-reader-trouble-shots.mjs <folder>
//
// Writes <state>-<device>-<mode>.png and manifest.json (with `checks`). Exits 1 when a check failed.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "files-reader-trouble-shots");
mkdirSync(out, { recursive: true });
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false, states: ["offline"] },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false, states: ["offline"] },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true, states: ["gone", "offline"] },
];
const MODES = ["dark", "light"];

const manifest = [];
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "CHECK ok" : "CHECK FAIL"} ${name}${detail && !ok ? `: ${detail}` : ""}`);
};

// 56 characters of a folder's name, under the system's own temporary folder.
const root = mkdtempSync(join(tmpdir(), "pill-trouble-"));
const dir = join(root, "Quarterly board pack and investor appendices, final cut");
mkdirSync(dir, { recursive: true });
const seed = () => {
  writeFileSync(join(dir, "Board minutes.md"), "# Minutes\n\nThe board met at the harbour office.\n".repeat(20));
  writeFileSync(join(dir, "Cap table.csv"), "holder,shares\nfounders,8000000\npool,1200000\n");
  writeFileSync(join(dir, "Investor letter.txt"), "Dear investors,\n\nThe quarter closed ahead of plan.\n");
};
seed();

const app = await openApp({ width: 1440, height: 900, scale: 1 });
await app.listen();
try {
  const node = (rows(app.hub, "node").find((n) => !n.revoked) ?? rows(app.hub, "node")[0]).id;
  const go = (screen) => app.run(`__pill.go({ project: null, screen: ${J(screen)} })`);
  const wait = (expr, ms = 30_000) => app.until(expr, ms).then(() => true, () => false);
  const reload = async () => {
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`).catch(() => {});
    await sleep(300);
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  const offline = (on) =>
    app.run(`(() => {
      const P = __pill.the();
      if (!P.__realRead) P.__realRead = P.read.bind(P);
      if (!P.__realFiles) P.__realFiles = P.files.bind(P);
      // The file's bytes: a stream ticket where the hub has a stream origin, else read in pieces (\`threadFile.piece\`).
      P.read = ${on} ? async (name, args) => { if (name === "files.stream_ticket") throw new Error("offline"); return P.__realRead(name, args); } : P.__realRead;
      P.files = ${on} ? async (q) => { if (q && q.what === "file") throw new Error("offline"); return P.__realFiles(q); } : P.__realFiles;
      return true;
    })()`);
  const ROW = (name) => `[...document.querySelectorAll('.main.fx [data-path]')].find((r) => r.getAttribute('data-path').endsWith(${J("/" + name)}))?.querySelector('.fx-n')`;
  const press = async (key) => {
    const codes = { Escape: 27, Enter: 13 };
    const base = { key, code: key, windowsVirtualKeyCode: codes[key], nativeVirtualKeyCode: codes[key] };
    await app.send("Input.dispatchKeyEvent", key === "Enter" ? { type: "keyDown", text: "\r", unmodifiedText: "\r", ...base } : { type: "rawKeyDown", ...base });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  };
  /** The trouble's words, its buttons and where they sit, and anything cut or sideways. */
  const MEASURE = `(() => {
    const box = document.querySelector('.main.fx [data-reader-trouble]');
    if (!box) return null;
    const pane = document.querySelector('.main.fx');
    const b = (e) => { const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), h: Math.round(r.height) }; };
    const btns = [...box.querySelectorAll('button')].map((e) => {
      const w = e.querySelector('span');
      const ids = (e.getAttribute('aria-describedby') ?? '').split(/\\s+/).filter(Boolean);
      return { label: e.textContent, title: e.title || null, ...b(e), cut: !!w && w.scrollWidth > w.clientWidth + 1, ellipsis: w ? getComputedStyle(w).textOverflow : null, described: ids.map((i) => document.getElementById(i)?.textContent ?? null).join(' | ') || null };
    });
    return {
      title: box.querySelector('h2')?.textContent ?? null,
      role: box.getAttribute('role'),
      btns,
      focus: document.activeElement?.textContent ?? null,
      sideways: document.documentElement.scrollWidth > innerWidth || pane.scrollWidth > pane.clientWidth,
      vw: innerWidth,
      at: document.documentElement.getAttribute('data-u-at'),
    };
  })()`;

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 0, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await app.send("Emulation.setEmitTouchEventsForMouse", { enabled: device.touch, configuration: device.mobile ? "mobile" : "desktop" }).catch(() => {});
    for (const mode of MODES) {
      for (const state of device.states) {
        const tag = `${state}/${device.name}/${mode}`;
        try {
          seed();
          await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
          await reload();
          await offline(state === "offline");
          await go({ kind: "files", node, path: dir });
          const file = state === "gone" ? "Investor letter.txt" : "Board minutes.md";
          const listed = await wait(`!!${ROW(file)} && ${ROW(file)}.getClientRects().length > 0`);
          check(`${tag}: the folder is listed`, listed);
          await app.run(`${ROW(file)}.focus(), true`);
          if (state === "gone") rmSync(join(dir, file));
          await press("Enter");
          const shown = await wait(`(() => { const m = ${MEASURE}; return !!m && m.btns.length > 0; })()`, 45_000);
          await sleep(600); // the focus and the fonts have settled
          // Away from every button: a hover is not what is being looked at.
          if (!device.touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: device.width - 4, y: device.height - 4 });
          const m = await app.run(MEASURE);
          const said = J(m);
          check(`${tag}: the reader says what went wrong`, shown && m && (state === "gone" ? m.title === "File not found" : m.title === "You're offline"), said);
          const back = m?.btns.find((x) => /^Back to /.test(x.label));
          check(`${tag}: ${state === "gone" ? "Back alone" : "Try again, then Back"}`, !!back && (state === "gone" ? m.btns.length === 1 : m.btns[0].label === "Try again" && m.btns.length === 2), said);
          check(`${tag}: every button 8px or more off each edge`, !!m && m.btns.every((x) => x.l >= 8 && x.r <= m.vw - 8), said);
          check(`${tag}: nothing scrolls sideways`, !!m && !m.sideways, said);
          check(`${tag}: Back's tip says it whole`, !!back && back.title === back.label, said);
          if (back?.cut) check(`${tag}: Back cut with an ellipsis`, back.ellipsis === "ellipsis", said);
          if (device.touch) check(`${tag}: a finger's height (44px)`, !!m && m.btns.every((x) => x.h >= 44), said);
          if (device.name === "phone") check(`${tag}: on the phone frame, Back ends in an ellipsis`, m?.at === "phone" && !!back?.cut, said);
          if (state === "gone") check(`${tag}: Back has the focus and is described by why`, m?.focus === back?.label && back?.described === "File not found | It may have been moved or removed.", said);
          const f = `${state}-${device.name}-${mode}.png`;
          await app.shot(join(out, f));
          manifest.push({ file: f, state, device: device.name, mode, facts: m });
          console.log(`SHOT ${f} ${J(m?.btns.map((x) => ({ label: x.label.slice(0, 24), l: x.l, r: x.r, h: x.h, cut: x.cut })))}`);
        } catch (e) {
          check(`${tag}: ran`, false, String(e?.stack ?? e).slice(0, 400));
        }
      }
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J({ manifest, checks }, null, 2));
  await app.close();
  rmSync(root, { recursive: true, force: true });
}
const failed = checks.filter((c) => !c.ok);
console.log(`${manifest.length} pictures, ${checks.length - failed.length}/${checks.length} checks ok`);
process.exit(failed.length ? 1 : 0);
