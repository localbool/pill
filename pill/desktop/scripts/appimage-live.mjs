// Pill's real AppImage added to the applications menu, driven through WebKit's own remote inspector
// (`pill/desktop/src/appimage.rs`). `appimage-live.sh` builds what this needs and runs it:
// `node appimage-live.mjs <folder of the AppImages> <folder for pictures and logs>`, in a home of its own ($HOME).
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, openSync, readFileSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";

const [IMAGES, OUT] = process.argv.slice(2);
const HOME = process.env.HOME;
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const INSPECT = "127.0.0.1:9333";
let bad = 0;
const check = (what, ok, more = "") => (ok || bad++, console.log(`${ok ? "ok  " : "FAIL"} ${what}${more === "" ? "" : `: ${typeof more === "string" ? more : J(more)}`}`));
const sh = (c) => { try { return execFileSync("sh", ["-c", c], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return ""; } };
const until = async (what, f, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(200)) {
    const got = await Promise.resolve().then(f).catch(() => null);
    if (got) return got;
  }
  check(`in time: ${what}`, false);
  throw new Error(`not in time: ${what}`);
};
const shot = (n) => sh(`import -window root ${OUT}/${n}.png`);

/** Runs `js` in the app's page: its value, or null where there is no page to ask (as desk-live.mjs does). */
async function run(js) {
  const list = await fetch(`http://${INSPECT}/`).then((r) => r.text());
  const paths = [...list.matchAll(/\/socket\/\d+\/\d+\/\w+/g)].map((m) => m[0]);
  for (const path of [...new Set(paths)].reverse()) {
    const got = await new Promise((done) => {
      const ws = new WebSocket(`ws://${INSPECT}${path}`);
      const end = (v) => (clearTimeout(timer), done(v), ws.close());
      const timer = setTimeout(() => end(undefined), 4000);
      const ask = { id: 1, method: "Runtime.evaluate", params: { expression: `(() => { try { return JSON.stringify({ v: (${js}) ?? null }) } catch (e) { return JSON.stringify({ e: String(e) }) } })()`, returnByValue: true } };
      ws.onerror = () => end(undefined);
      ws.onmessage = (m) => {
        const got = JSON.parse(m.data);
        if (got.method === "Target.targetCreated" && got.params.targetInfo.type === "page" && !got.params.targetInfo.isProvisional) ws.send(J({ id: 9, method: "Target.sendMessageToTarget", params: { targetId: got.params.targetInfo.targetId, message: J(ask) } }));
        const inner = got.method === "Target.dispatchMessageFromTarget" ? JSON.parse(got.params.message) : got;
        if (inner.id === 1 && inner.result) end(inner.result.result?.value);
      };
    });
    if (typeof got === "string") {
      const { v, e } = JSON.parse(got);
      if (e) throw new Error(e);
      return v;
    }
  }
  return null;
}
/** What a promise of the page's comes to. */
async function ask(js) {
  await run(`(window.__r = null, Promise.resolve(${js}).then((v) => { window.__r = { v }; }, (e) => { window.__r = { e: String(e) }; }), true)`);
  const r = await until(`an answer to ${js}`, () => run(`window.__r`), 15_000);
  if (r.e) throw new Error(r.e);
  return r.v;
}
const MENU = `window.__PILL_DESKTOP__.appimage`;
const state = () => ask(`${MENU}.getState()`);
const press = (within, label) => run(`(() => { const b = [...document.querySelectorAll(${J(`${within} button`)})].find((b) => b.getClientRects().length && b.textContent.trim() === ${J(label)}); b.click(); return true; })()`);
/** Pressed with the mouse, as a person does: the focus leaves the composer with it, which a page's own click() does not do. */
async function pressByMouse(within, label) {
  const button = `[...document.querySelectorAll(${J(`${within} button`)})].find((b) => b.getClientRects().length && !b.disabled && b.textContent.trim() === ${J(label)})`;
  const spot = await until(`${label} to press`, () => run(`(() => { const r = ${button}.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`));
  // Where the page itself begins, under the window's title bar.
  const info = sh(`xwininfo -id "$(xdotool search --onlyvisible --name '^Pill' | tail -1)"`);
  const [x, y] = ["X", "Y"].map((axis) => Number(new RegExp(`Absolute upper-left ${axis}:\\s*(-?\\d+)`).exec(info)?.[1]));
  sh(`xdotool mousemove ${x + spot[0]} ${y + spot[1]}`);
  await until(`the mouse over ${label}`, () => run(`${button}.matches(':hover')`), 10_000);
  sh("xdotool click 1");
}
const TOAST = (words) => `[...document.querySelectorAll('.u-toast-card')].some((c) => c.textContent.includes(${J(words)}))`;

const at = (p) => join(HOME, p);
const CANONICAL = at(".local/bin/Pill.AppImage");
const ENTRY = at(".local/share/applications/dev.pill.app.desktop");
const ICON = at(".local/share/icons/dev.pill.app.png");
const NEW = at("Downloads/Pill-v1.0.2-linux.AppImage");
const OLD = at("Downloads/Pill-v1.0.1-linux.AppImage");
const DATA = at(".local/share/dev.pill.app");
const sum = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const image = (version) => join(IMAGES, `Pill-v${version}-linux.AppImage`);
const download = (version, to) => (copyFileSync(image(version), to), chmodSync(to, 0o755));

/** The app's own process, where there is one: its id, the AppImage it says it runs from, its mount and its umask. */
function app() {
  for (const pid of sh("pgrep -x pill-desktop").split("\n").filter(Boolean)) {
    try {
      const env = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
      return { pid: Number(pid), from: env.APPIMAGE, mount: env.APPDIR, exe: readlinkSync(`/proc/${pid}/exe`), umask: umask(pid) };
    } catch {
      // Gone meanwhile.
    }
  }
  return null;
}
const umask = (pid) => /^Umask:\s*(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
const log = openSync(`${OUT}/app.log`, "a");
const env = { ...process.env, WEBKIT_INSPECTOR_HTTP_SERVER: INSPECT };
/** Opened as a person opens it, and up: its page answers, and this version may be added. */
async function open(program, args = []) {
  spawn(program, args, { stdio: ["ignore", log, log], env, detached: true, cwd: HOME }).unref();
  await up();
}
async function up() {
  await until("the app's page", () => run(`!!document.querySelector('.app.r27, .ofl') && !!window.__PILL_DESKTOP__`), 150_000);
  // The setup guide is closed, as a person closes it.
  await run(`(localStorage.setItem('pill.welcome-seen', '1'), location.hash.startsWith('#/onboarding') && (location.hash = '#/'), true)`);
  await run(WATCH);
}
/** Where "Set up Pill" and the card under it stand from here on, frame by frame: `[its top, its steps, the card's top, left and width]`. */
const WATCH = `(() => {
  if (window.__places) return true;
  const w = (window.__places = []);
  const look = () => {
    const gs = document.querySelector('.gs'), card = document.querySelector('.aip');
    const now = [gs && gs.offsetTop, gs && gs.querySelectorAll('.gs-steps > li').length, card && [card.offsetTop, card.offsetLeft, card.offsetWidth]];
    if ((gs || card) && JSON.stringify(now) !== JSON.stringify(w.at(-1))) w.push(now);
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  return true;
})()`;
const settled = () => until("this version is up", async () => !(await state()).busy, 60_000);
async function quit() {
  const was = app();
  if (was) process.kill(was.pid, "SIGTERM");
  await until("Pill quits", () => !app(), 60_000);
  await wait(1500);
}
async function settings() {
  await run(`(location.hash = '#/settings/general', true)`);
  await until("the section", () => run(`!!document.querySelector('[data-applications]')`), 30_000);
  await run(`(document.querySelector('[data-applications]').scrollIntoView({ block: 'center' }), true)`);
  await wait(700);
}
const rows = () => run(`[...document.querySelectorAll('[data-applications] .us-rows .us-row')].filter((r) => r.getClientRects().length).map((r) => [...r.querySelectorAll('.us-row-n, .us-row-s, .us-row-v')].map((e) => e.textContent.trim()).join(' | '))`);
const actions = () => run(`[...document.querySelectorAll('[data-applications] button')].filter((b) => b.getClientRects().length).map((b) => b.textContent.trim())`);

try {
  // ---------------------------------------------------------------- a download, added from Home
  download("1.0.2", NEW);
  const bytes = sum(NEW);
  await open(NEW);
  const first = app();
  check("its own process says which AppImage it is, and runs from its mount", first?.from === NEW && !!first?.mount && first.exe.startsWith(first.mount), first);
  await settled();
  let s = await state();
  check("known for an AppImage in Downloads", s.state === "not_added" && s.move_mode === "move" && s.running_from === NEW && s.canonical_path === CANONICAL && s.current_version === "1.0.2" && s.prompt, s);
  await until("the card on Home", () => run(`document.querySelector('.aip')?.dataset.appimage === 'not_added'`), 60_000);
  await wait(3_000);
  shot("1-card");
  check("the card is whole in its own window", await run(`(() => { const r = document.querySelector('.aip-c').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && [56, 100, 116].includes(Math.round(r.height)); })()`), await run(`(() => { const r = document.querySelector('.aip-c').getBoundingClientRect(); return [r.left, r.top, r.width, r.height, innerWidth]; })()`));
  const places = await run(`window.__places`);
  check("it came under Set up Pill, and has not moved since", places.some((p) => p[2]) && places.filter((p) => p[2]).every((p) => p[0] !== null && J(p) === J(places.find((q) => q[2]))), places);
  // Where the composer has the focus a restart would wait: someone may be typing.
  await run(`(document.querySelector('.comp [contenteditable], .comp textarea')?.focus(), true)`);
  await pressByMouse(".aip", "Add to Applications");
  await until("Pill opens again from its new place", () => app()?.from === CANONICAL, 120_000);
  await up();
  const second = app();
  check("another process, from the copy", second.pid !== first.pid && second.exe.startsWith(second.mount), second);
  await until("the toast", () => run(TOAST("Added to Applications")), 60_000);
  shot("2-added");
  s = await state();
  check("added", s.state === "added" && s.move_mode === "in_place" && s.running_from === CANONICAL, s);
  check("the copy is the download, whole and to run", sum(CANONICAL) === bytes && (statSync(CANONICAL).mode & 0o777) === 0o755);
  check("the download is gone, and nothing else is left", !existsSync(NEW) && J(readdirSync(at(".local/bin"))) === J(["Pill.AppImage"]) && !existsSync(join(DATA, "appimage-integration/undo")) && !existsSync(join(DATA, "appimage-integration/pending-move.json")), { bin: readdirSync(at(".local/bin")), downloads: readdirSync(at("Downloads")) });
  const entry = readFileSync(ENTRY, "utf8");
  check("the entry is one the desktop takes", sh(`desktop-file-validate '${ENTRY}' && echo fine`) === "fine" && entry.includes(`Exec="${CANONICAL}" %U`) && entry.includes("X-AppImage-Version=1.0.2") && entry.includes("StartupWMClass=pill-desktop"), entry);
  check("and its icon is a picture", readFileSync(ICON).subarray(1, 4).toString() === "PNG", sh(`file -b '${ICON}'`));
  check("the window is the class the entry names", sh(`xprop -id "$(xdotool search --onlyvisible --name '^Pill' | tail -1)" WM_CLASS`).toLowerCase().includes("pill-desktop"), sh(`xprop -id "$(xdotool search --onlyvisible --name '^Pill' | tail -1)" WM_CLASS`));
  const hub = sh("pgrep -x pill-hub").split("\n")[0];
  check("Pill and its hub have the person's umask", second.umask === "0022" && umask(hub) === "0022", { app: second.umask, hub: hub && umask(hub) });
  check("the updater swaps the copy", (await ask(`window.__PILL_DESKTOP__.updater.getState()`)).install_mode === "self_update");

  // ---------------------------------------------------------------- out of the menu, and back
  await settings();
  check("Settings says so", J(await rows()) === J(["Applications menu | Added", "Location | ~/.local/bin/Pill.AppImage"]), await rows());
  shot("3-settings-added");
  await press("[data-applications]", "Remove from Applications");
  await until("taken out", () => !existsSync(ENTRY));
  check("Remove takes the entry and the icon alone", !existsSync(ICON) && existsSync(CANONICAL));
  await until("Undo", () => run(TOAST("Removed from Applications")));
  await wait(400);
  shot("4-removed");
  await run(`([...document.querySelectorAll('.u-toast-card button')].find((b) => /^Undo/.test(b.textContent.trim())).click(), true)`);
  await until("back", () => existsSync(ENTRY));
  check("Undo puts both back as they were", readFileSync(ENTRY, "utf8") === entry && existsSync(ICON));
  await until("Settings says it is back", () => run(`document.querySelector('[data-applications]').dataset.applications === 'added'`));
  await press("[data-applications]", "Remove from Applications");
  await until("taken out again", () => !existsSync(ENTRY));
  await quit();

  // ---------------------------------------------------------------- an older one, met by the newer copy there
  download("1.0.1", OLD);
  await open(OLD);
  await settled();
  s = await state();
  check("the newer copy there is known for what it is", s.state === "not_added" && s.copy_there && s.other_version === "1.0.2" && !s.can_replace && !s.prompt && s.current_version === "1.0.1", s);
  await settings();
  check("Settings says so too", J(await rows()) === J(["Applications menu | Not added", "Location | ~/.local/bin/Pill.AppImage", "Version there | 1.0.2", "Running from | ~/Downloads/Pill-v1.0.1-linux.AppImage", "This version | 1.0.1"]), await rows());
  shot("5-newer-there");
  await press("[data-applications]", "Add to Applications");
  await until("its entry", () => existsSync(ENTRY));
  await until("the other copy is in the menu", async () => (await state()).state === "other_copy");
  await wait(500);
  shot("6-entry-only");
  check("only the entry is written: neither file is touched, and Pill goes on", sum(CANONICAL) === bytes && existsSync(OLD) && app()?.from === OLD && readFileSync(ENTRY, "utf8").includes("X-AppImage-Version=1.0.2"));
  check("and an older one is not offered in its place", J(await actions()) === J([]), await actions());
  await quit();

  // ---------------------------------------------------------------- opened as the desktop opens it
  await open("gio", ["launch", ENTRY]);
  check("the menu's entry opens the copy", app()?.from === CANONICAL, app());
  await settled();
  check("added, with nothing to say", (await state()).state === "added" && !(await state()).just_added);
  await quit();

  // ---------------------------------------------------------------- a copy that does not open
  for (const file of [ENTRY, ICON, CANONICAL]) sh(`rm -f '${file}'`);
  await open(OLD);
  await settled();
  // Asked of the shell, not of the page: its own restart is held off, so the copy can be spoilt first.
  await ask(`${MENU}.add()`);
  await until("the copy made", async () => (await state()).state === "restart_pending", 90_000);
  chmodSync(CANONICAL, 0o644);
  const before = app().pid;
  await run(`(void ${MENU}.restart(), true)`);
  await until("the original opens again", () => app() && app().pid !== before && app().from === OLD, 120_000);
  await up();
  await settled();
  s = await state();
  check("it says why", s.state === "error" && s.error_code === "start_failed", s);
  check("nothing of the try is left, and the original is", !existsSync(CANONICAL) && !existsSync(ENTRY) && !existsSync(ICON) && existsSync(OLD) && !existsSync(join(DATA, "appimage-integration/undo")));
  check("with the person's umask on the way back too", app().umask === "0022", app().umask);
  await settings();
  shot("7-start-failed");
  await quit();
  check("nothing left running", !sh("pgrep -x pill-hub"), sh("pgrep -ax pill-hub"));
} catch (e) {
  bad++;
  console.log(`STOPPED ${e.stack}`);
  shot("stopped");
  console.log("page:", await run(`location.href + ' | ' + document.body.innerText.slice(0, 400)`).catch((x) => String(x)));
  console.log("state:", J(await state().catch(String)), "updater:", J(await ask(`window.__PILL_DESKTOP__.updater.getState()`).catch(String)), "focus:", await run(`document.activeElement?.outerHTML.slice(0, 160)`).catch(String));
  console.log("app:", J(app()), "files:", sh(`cd '${HOME}' && find . -path ./.cache -prune -o -newer '${IMAGES}' -type f -print | grep -iE 'pill|bin/' | head -20`));
}
console.log(bad ? `${bad} FAILED` : "ALL OK");
process.exit(bad ? 1 : 0);
