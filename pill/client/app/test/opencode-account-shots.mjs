// Pictures of the account harnesses' one sign-in at the hub, for looking at by eye (the Step 3 visual audit), each
// checked as it is taken: Settings > Models, OpenCode (not signed in, a device code waiting, Copied, the sign-in
// failed, Go with its 5-hour, Weekly and Monthly windows and the models it found, Free, API Provider, pill-router), Muse
// Code (not signed in, waiting, failed, signed in), each signed-in account's own page through Manage account (its
// Account section, then its Models section: one model list a page, #32222), Claude Code (signed in, Sign out asked,
// lapsed), Antigravity leased from pill-router (Via pill-router, its On switch and Manage account alone, then its own
// page) and onboarding's Harnesses with OpenCode and Muse Code open. Desktop 1440x900 with a mouse, tablet 834x1194 and phone 390x844 with a
// finger, Ink and Paper.
//
// A real hub (demo/run.mjs) with OpenCode and Muse Code added; their sign-ins are stood in on the page, as resets.mjs
// stands in saved resets: the hub this runs against may not sign OpenCode in yet, and none reaches a provider here. The
// sign-in commands for them are answered here, nothing is sent anywhere. Everything else is the real hub's.
//
// CHROME=… node test/opencode-account-shots.mjs <folder>
// Writes <folder>/*.png, manifest.json and manifest.md; exits 1 when a check failed.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { createServer } from "node:http";
import { DEVICE_CODE, LAYER, leasedAntigravity, signedMuse, signedOpenCode } from "./account-layer.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]);
const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const BAD = /[·—–]/;

const VIEWPORTS = [
  { name: "1440x900", width: 1440, height: 900, finger: false },
  { name: "834x1194-coarse", width: 834, height: 1194, finger: true },
  { name: "390x844-coarse", width: 390, height: 844, finger: true },
];
const MODES = ["ink", "paper"];
const H = 3_600_000;
// What the page says, read in it.
const page = `document.querySelector('.us-page')`;
const title = `document.querySelector('.us-page #us-t')?.textContent.trim()`;
const acct = `document.querySelector('.us-page .hx-page .acx-acct')`;
const btn = (within, words) => `[...(${within})?.querySelectorAll('button, a') ?? []].find((b) => b.textContent.trim() === ${J(words)})`;
const segItem = (words) => `[...document.querySelectorAll('.us-page .hx-seg [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === ${J(words)})`;
const FACTS = `(() => {
  const root = document.querySelector('.us-page') ?? document.querySelector('.onb');
  const text = root?.innerText ?? '';
  const a = document.querySelector('.us-page .acx .acx-acct, .onb .acx-acct');
  const col = document.querySelector('.us-page .u-set-col');
  const go = document.querySelector('.acx-dev a.btn.acx-go');
  const buttons = [...(root?.querySelectorAll('button, a.btn') ?? [])].map((b) => b.textContent.trim()).filter(Boolean);
  return {
    text,
    // A model list inside the account panel: never, on any page (#32222).
    models: !!document.querySelector('.us-page .acx-acct .acx-models, .onb .acx-acct .acx-models'),
    // The page's Models headings: one section at most, the harness's own or the account's own.
    sections: [...(col?.querySelectorAll('h2, h3') ?? [])].filter((h) => h.textContent.trim() === 'Models').length,
    manage: buttons.includes('Manage account'),
    // Its accessible name starts with the words it shows (WCAG 2.5.3 Label in Name): "Manage account: <label>".
    manageNames: [...(root?.querySelectorAll('.acx-manage') ?? [])].map((b) => b.getAttribute('aria-label') ?? ''),
    // A leased account's On switch, a row of the panel's ledger.
    onSwitch: !!a?.querySelector('[role=switch]'),
    acctSec: !!document.querySelector('.us-page .hx-acct'),
    acctModels: !!document.querySelector('.us-page .acx-models-sec > .acx-models'),
    modelsAfterAccount: !!document.querySelector('.us-page .hx-acct + .acx-models-sec'),
    hash: location.hash,
    addModel: !!a?.querySelector('input[placeholder="Add a model"]'),
    signOut: buttons.includes('Sign out'),
    signInAgain: buttons.includes('Sign in again'),
    signIn: buttons.includes('Sign in'),
    tryAgain: buttons.includes('Try again'),
    cancel: buttons.includes('Cancel'),
    refresh: buttons.includes('Refresh models'),
    code: document.querySelector('.acx-code')?.textContent.trim() ?? '',
    copy: document.querySelector('.acx-cp')?.textContent.trim() ?? '',
    goDecoration: go ? getComputedStyle(go).textDecorationLine : null,
    goWords: go?.textContent.trim() ?? '',
    seg: [...document.querySelectorAll('.us-page .hx-seg [data-slot=segmented-control-item], .onb .onb-seg button, .onb [role=radiogroup] [role=radio]')].map((b) => b.textContent.trim()),
    usage: [...document.querySelectorAll('.us-page .hx-use .acx-uw .u-row-n')].map((n) => n.textContent.trim()),
    usageSection: !!document.querySelector('.us-page .hx-use'),
    nodePanel: !!document.querySelector('.nsx, [class*=node-sign], .acx-nodes') || /On each (machine|node)/.test(text),
    plan: a?.querySelector('.acx-state .u-row-s')?.textContent.trim() ?? '',
    nameLines: (() => { const n = a?.querySelector('.acx-state .u-row-n'); if (!n) return 0; const r = document.createRange(); r.selectNodeContents(n); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; })(),
    remove: buttons.includes('Remove sign-in'),
    sentTail: (window.__shot?.sent ?? []).filter((c) => /^account\.(cancel_sign_in|remove)$/.test(c.name)).slice(-2).map((c) => c.name),
    copiedSaid: document.querySelector('.acx-dev [role=status].sr')?.textContent.trim() ?? '',
    status: a?.querySelector('.acx-state .u-set-v')?.textContent.trim() ?? '',
    statusBad: !!a?.querySelector('.acx-state .u-set-v.fault'),
    confirm: document.querySelector('.pcf')?.innerText ?? '',
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
    rows: [...document.querySelectorAll('.us-page ul[aria-label=Harnesses] > li[data-harness]')].map((li) => [li.querySelector('.u-row-n')?.textContent.trim(), li.querySelector('.u-row-e .u-set-v')?.textContent.trim()]),
  };
})()`;

const manifest = [];
const failures = [];

/** A stand-in pill-router: `/v1/capabilities` as pill-router answers it, any other path 404 (pill-router.test.mjs). */
const router = await new Promise((done) => {
  const caps = { service: "pill-router", version: "0.2.0", auth: { data_plane_protected: false }, grant_brokers: { antigravity: { available: false } }, models: [{ id: "kimi-k2.5", wires: ["openai_responses", "openai_chat"], recommended_harnesses: ["opencode"] }] };
  const server = createServer((req, res) => {
    res.writeHead(req.url === "/v1/capabilities" ? 200 : 404, { "content-type": "application/json" });
    res.end(req.url === "/v1/capabilities" ? J(caps) : "{}");
  });
  server.listen(0, "127.0.0.1", () => done({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
});
const app = await openApp({ width: 1440, height: 900, hover: true });
try {
  // OpenCode and Muse Code added, as a member adds them; Claude Code and Codex the seed's.
  for (const name of ["opencode", "muse"]) cmd(app.hub, "harness.add", { name, version: "1" });
  for (const vp of VIEWPORTS) {
    for (const mode of MODES) {
      const tag = `${vp.name}-${mode}`;
      const fresh = async (hash) => {
        await app.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 2, mobile: vp.width <= 600 });
        await app.send("Emulation.setTouchEmulationEnabled", vp.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        // The layer goes in on Home, before any page that reads accounts is drawn: a list watched before it never hears it.
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main')`, 30_000);
        await app.send("Emulation.setEmulatedMedia", { features: vp.finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [{ name: "hover", value: "hover" }, { name: "pointer", value: "fine" }] });
        await app.run(LAYER);
        await app.run(`location.hash = ${J(hash)}`);
        await wait(900);
      };
      const go = async (hash, ready) => {
        await app.run(`location.hash = ${J(hash)}`);
        await app.until(ready, 15_000);
        await wait(450);
      };
      /** The page at rest, top to bottom: its scroller stepped a screen at a time (four at most). */
      const shoot = async (name) => {
        const files = [];
        await app.run(`window.__scroller = (() => { const at = document.querySelector('.us-page .u-set-col, .onb .onb-real, .onb'); let s = at?.parentElement; while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1)) s = s.parentElement; return s ?? document.scrollingElement; })(); window.__scroller.scrollTop = 0; true`);
        for (let i = 1; i <= 4; i++) {
          await wait(i === 1 ? 350 : 250);
          const file = `${name}-${tag}-${i}.png`;
          await app.shot(join(out, file));
          files.push(file);
          const more = await app.run(`(() => { const s = window.__scroller; const before = s.scrollTop; s.scrollTop = before + s.clientHeight - 96; return s.scrollTop > before + 4; })()`);
          if (!more) break;
        }
        return files;
      };
      /** One state: its pictures, and what the page says checked against what it should. */
      const state = async (route, name, checks) => {
        const files = await shoot(name);
        const f = await app.run(FACTS);
        const failed = [];
        for (const [what, ok] of checks(f)) if (!ok) failed.push(what);
        if (BAD.test(f.text)) failed.push("a mid-dot or dash on the page");
        if (f.overflow) failed.push("the page overflows sideways");
        if (f.sections > 1) failed.push(`${f.sections} Models sections on one page`);
        if (f.models) failed.push("a model list inside the account panel");
        if (f.nameLines > 1) failed.push(`the sign-in row's name breaks over ${f.nameLines} lines`);
        manifest.push({ route, state: name, viewport: vp.name, theme: mode, files, facts: { status: f.status, plan: f.plan, seg: f.seg, usage: f.usage, code: f.code, copy: f.copy, goDecoration: f.goDecoration }, failed });
        for (const w of failed) failures.push(`${route} / ${name} [${tag}]: ${w}`);
        console.log(`${failed.length ? "FAIL" : "ok  "} ${route} / ${name} [${tag}]${failed.length ? `: ${failed.join("; ")}` : ""}`);
      };
      const harnessPage = (label) => `${title} === ${J(label)} && !!document.querySelector('.us-page .hx-page')`;
      /** On its Account side, as a member puts it there: the seed's OpenRouter lists OpenCode, so it starts on API. */
      const toAccount = async () => {
        if (!(await app.run(`!!${acct}`))) await app.run(`${segItem("Account")}?.click()`);
        await app.until(`!!${acct}`, 8_000);
        await wait(300);
      };

      // ---------------------------------------------------------------- OpenCode
      await fresh("/settings/models");
      await app.run(`(window.__shot.auth.opencode = { mode: "account" }, window.__shot.auth.muse = { mode: "account" }, window.__shot.tell())`);
      await go("/settings/models/opencode", harnessPage("OpenCode"));
      await toAccount();
      // Not signed in: Account | API Provider, the status row and Sign in, nothing else.
      await state("Settings > Models > OpenCode", "opencode-unsigned", (f) => [
        ["Account | API Provider", f.seg.join("|") === "Account|API Provider"],
        ["Not signed in", f.status === "Not signed in" && f.signIn],
        ["no Models while not signed in", !f.models && !f.addModel],
        ["no Sign out while not signed in", !f.signOut],
        ["one sign-in at the hub", !f.nodePanel],
      ]);
      // Sign in: the hub adds the account and sends the device code.
      await app.run(`${btn(acct, "Sign in")}.click()`);
      await app.until(`!!document.querySelector('.us-page .acx-code')`, 10_000);
      await state("Settings > Models > OpenCode", "opencode-waiting", (f) => [
        ["the code shown", f.code === DEVICE_CODE],
        ["the row says Finish signing in, never the code again", f.status === "Finish signing in"],
        ["Open the sign-in page, never underlined", f.goWords === "Open the sign-in page" && f.goDecoration === "none"],
        ["Cancel offered", f.cancel],
        ["no Models while waiting", !f.models && !f.addModel],
        ["no Sign out while waiting", !f.signOut],
        ["one sign-in at the hub", !f.nodePanel],
      ]);
      await app.run(`document.querySelector('.us-page .acx-cp').click()`);
      await app.until(`document.querySelector('.us-page .acx-cp')?.textContent.trim() === 'Copied'`, 3_000).catch(() => null);
      await state("Settings > Models > OpenCode", "opencode-copied", (f) => [
        ["Copy says Copied", f.copy === "Copied"],
        ["Code copied said once to a screen reader", f.copiedSaid === "Code copied"],
      ]);
      await app.until(`document.querySelector('.us-page .acx-cp')?.textContent.trim() === 'Copy'`, 4_000).catch(() => failures.push(`OpenCode Copied never went back to Copy [${tag}]`));
      // The code expired: the failure in place, Sign in again; still no Models and no Sign out.
      await app.run(`window.__shot.signIn("opencode", "failed", "The code expired before it was entered")`);
      await app.until(`!document.querySelector('.us-page .acx-code')`, 5_000);
      await state("Settings > Models > OpenCode", "opencode-failed", (f) => [
        ["the failure said", f.statusBad && /expired/i.test(f.status)],
        ["Sign in or Try again offered", f.signIn || f.tryAgain],
        ["no Models after a failed first sign-in", !f.models && !f.addModel],
        ["no Sign out after a failed first sign-in", !f.signOut],
        ["Remove for a first sign-in that ended", f.remove],
      ]);
      // Remove: the row goes, back to Not signed in with nothing left behind.
      await app.run(`${btn(acct, "Remove sign-in")}.click()`);
      await app.until(`!window.__shot.rows.account.has("opencode")`, 5_000).catch(() => null);
      await wait(400);
      await state("Settings > Models > OpenCode", "opencode-removed", (f) => [
        ["the row is gone", !f.remove && !f.signOut && f.status === "Not signed in" && f.signIn],
      ]);
      // Sign in, then Cancel: a first sign-in called off takes its row with it.
      await app.run(`${btn(acct, "Sign in")}.click()`);
      await app.until(`!!document.querySelector('.us-page .acx-code')`, 10_000);
      await app.run(`${btn("document.querySelector('.us-page .acx-dev')", "Cancel")}.click()`);
      await app.until(`!window.__shot.rows.account.has("opencode")`, 5_000).catch(() => null);
      await wait(400);
      await state("Settings > Models > OpenCode", "opencode-cancelled", (f) => [
        ["the row is gone after Cancel", f.status === "Not signed in" && f.signIn && !f.remove],
        ["cancel then remove sent", JSON.stringify(f.sentTail) === JSON.stringify(["account.cancel_sign_in", "account.remove"])],
      ]);
      // Go: its plan, Usage's three windows by their names, the models it found and Refresh models.
      await app.run(`(window.__shot.clearSignIns("opencode"), window.__shot.account("opencode", ${J(signedOpenCode(true))}))`);
      await app.until(`!!document.querySelector('.us-page .hx-use')`, 5_000).catch(() => null);
      await state("Settings > Models > OpenCode", "opencode-go", (f) => [
        ["plan Go", f.plan === "Go"],
        ["Signed in", f.status === "Signed in"],
        ["5-hour, Weekly, Monthly", f.usage.join("|") === "5-hour|Weekly|Monthly"],
        ["one Models section, none in Source", f.sections === 1 && !f.models],
        ["Manage account, Sign in again and Sign out", f.manage && f.signInAgain && f.signOut],
      ]);
      // Manage account: the account's own page, its Account section then its Models section (the models it found,
      // Refresh models), and no Manage account there.
      await app.run(`${btn(acct, "Manage account")}.click()`);
      await app.until(`location.hash === '#/settings/models/provider/opencode' && !!document.querySelector('.us-page .acx-models-sec .acx-models')`, 10_000).catch(() => null);
      await state("Settings > Models > OpenCode > Account", "opencode-account-page", (f) => [
        ["the account's own page", f.hash === "#/settings/models/provider/opencode"],
        ["Account, then Models in a section of its own", f.acctSec && f.acctModels && f.modelsAfterAccount && f.sections === 1],
        ["the models it found, Refresh models", f.refresh && /kimi-k2\.5/.test(f.text)],
        ["Sign in again and Sign out under Account, no Manage account", f.signInAgain && f.signOut && !f.manage],
      ]);
      await go("/settings/models/opencode", harnessPage("OpenCode"));
      await toAccount();
      // Free: no Usage at all, its models.
      await app.run(`window.__shot.account("opencode", ${J(signedOpenCode(false))})`);
      await app.until(`!document.querySelector('.us-page .hx-use')`, 5_000).catch(() => null);
      await state("Settings > Models > OpenCode", "opencode-free", (f) => [
        ["plan Free", f.plan === "Free"],
        ["no Usage", !f.usageSection],
        ["one Models section, none in Source", f.sections === 1 && !f.models],
        ["Manage account", f.manage],
      ]);
      // API Provider: the picker in place of the account.
      await app.run(`${segItem("API Provider")}.click()`);
      await app.until(`!!document.querySelector('.us-page .hx-api')`, 5_000);
      await state("Settings > Models > OpenCode", "opencode-api", (f) => [["the API provider picker", /Provider|No API provider yet/.test(f.text) && !f.models]]);
      // pill-router connected (the stand-in, through the hub's own connect): the third choice, and OpenCode on it.
      await app.run(`__pill.the().send("pill_router.connect", { url: ${J(router.url)} }).answer.then((a) => a.ok !== false)`);
      await app.until(`!!${segItem("pill-router")}`, 15_000);
      await app.run(`${segItem("pill-router")}.click()`);
      await wait(900);
      await state("Settings > Models > OpenCode", "opencode-pill-router", (f) => [["Account | API Provider | pill-router", f.seg.join("|") === "Account|API Provider|pill-router"]]);
      await app.run(`__pill.the().send("pill_router.disconnect", {}).answer.then(() => true)`);
      await app.until(`!${segItem("pill-router")}`, 15_000).catch(() => null);
      await app.run(`(window.__shot.auth.opencode = { mode: "account", account: "opencode" }, window.__shot.account("opencode", ${J(signedOpenCode(true))}))`);

      // ---------------------------------------------------------------- Models list
      await go("/settings/models", `!!document.querySelector('.us-page ul[aria-label=Harnesses]')`);
      await state("Settings > Models", "models-list", (f) => [
        ["OpenCode signed in", f.rows.some(([n, w]) => n === "OpenCode" && w === "Signed in")],
        ["Muse Code not set up", f.rows.some(([n, w]) => n === "Muse Code" && w === "Not set up")],
      ]);

      // ---------------------------------------------------------------- Muse Code
      await go("/settings/models/muse", harnessPage("Muse Code"));
      await toAccount();
      await state("Settings > Models > Muse Code", "muse-unsigned", (f) => [
        ["Account | API Provider", f.seg[0] === "Account" && f.seg[1] === "API Provider"],
        ["Not signed in", f.status === "Not signed in" && f.signIn],
        ["no Models, no Sign out", !f.models && !f.signOut],
        ["one sign-in at the hub, never On each machine", !f.nodePanel],
      ]);
      await app.run(`${btn(acct, "Sign in")}.click()`);
      await app.until(`!!document.querySelector('.us-page .acx-code')`, 10_000);
      await state("Settings > Models > Muse Code", "muse-waiting", (f) => [
        ["the code shown", f.code === DEVICE_CODE],
        ["never underlined", f.goDecoration === "none"],
        ["no Models, no Sign out", !f.models && !f.signOut],
        ["one sign-in at the hub", !f.nodePanel],
      ]);
      await app.run(`window.__shot.signIn("muse", "failed", "Meta turned the sign-in down")`);
      await app.until(`!document.querySelector('.us-page .acx-code')`, 5_000);
      await state("Settings > Models > Muse Code", "muse-failed", (f) => [
        ["the failure said", f.statusBad],
        ["no Models, no Sign out", !f.models && !f.addModel && !f.signOut],
        ["Remove for a first sign-in that ended", f.remove],
        ["one sign-in at the hub", !f.nodePanel],
      ]);
      await app.run(`(window.__shot.clearSignIns("muse"), window.__shot.account("muse", ${J(signedMuse)}))`);
      await app.until(`!!${btn(acct, "Manage account")}`, 5_000).catch(() => null);
      await state("Settings > Models > Muse Code", "muse-signed-in", (f) => [
        ["Signed in", f.status === "Signed in"],
        ["one Models section, none in Source", f.sections === 1 && !f.models],
        ["Manage account, Sign in again, Sign out", f.manage && f.signInAgain && f.signOut],
        ["one sign-in at the hub", !f.nodePanel],
      ]);
      await app.run(`${btn(acct, "Manage account")}.click()`);
      await app.until(`location.hash.startsWith('#/settings/models/provider/') && !!document.querySelector('.us-page .acx-models-sec .acx-models')`, 10_000).catch(() => null);
      await state("Settings > Models > Muse Code > Account", "muse-account-page", (f) => [
        ["the account's own page", f.hash.startsWith("#/settings/models/provider/")],
        ["Account, then Models in a section of its own", f.acctSec && f.acctModels && f.modelsAfterAccount && f.sections === 1],
        ["its models", /muse-spark|Muse Spark/i.test(f.text)],
        ["Sign in again and Sign out under Account, no Manage account", f.signInAgain && f.signOut && !f.manage],
      ]);

      // ---------------------------------------------------------------- Claude Code (regression)
      if (vp.name !== "834x1194-coarse") {
        const claude = { state: "ok", credential: "stored", cause: "", windows: [
          { name: "five_hour", kind: { kind: "short" }, used: 0.31, resets_at: Date.now() + 2 * H },
          { name: "seven_day", kind: { kind: "week" }, used: 0.57, resets_at: Date.now() + 3 * 24 * H },
          { name: "fable-week", kind: { kind: "scoped", models: ["claude-fable-5-2"] }, used: 0.12, resets_at: Date.now() + 3 * 24 * H },
        ] };
        await app.run(`(window.__shot.patch.set("Claude Max", ${J(claude)}), window.__shot.tell())`);
        await go("/settings/models/claude-code", harnessPage("Claude Code"));
        await state("Settings > Models > Claude Code", "claude-signed-in", (f) => [
          ["Signed in, plan Max", f.status === "Signed in" && f.plan === "Max"],
          ["windows by their names", f.usage.join("|") === "5-hour|Weekly|Weekly (Fable)"],
          ["Sign out", f.signOut],
          ["Manage account", f.manage],
        ]);
        await app.run(`${btn(acct, "Sign out")}.click()`);
        await app.until(`!!document.querySelector('.pcf')`, 5_000);
        await state("Settings > Models > Claude Code", "claude-sign-out-confirm", (f) => [["Sign out of Claude Code?", /Sign out of Claude Code\?/.test(f.confirm)]]);
        await app.run(`${btn("document.querySelector('.pcf')", "Cancel")}?.click()`);
        await wait(300);
        await app.run(`(window.__shot.patch.set("Claude Max", { ...${J(claude)}, state: "sign_in", cause: "The sign-in expired" }), window.__shot.tell())`);
        await wait(400);
        await state("Settings > Models > Claude Code", "claude-lapsed", (f) => [
          ["Sign in again said, in the fault colour", f.statusBad],
          ["a lapsed sign-in keeps Sign out", f.signOut],
          ["no Models while lapsed", !f.models],
        ]);
        await app.run(`(window.__shot.patch.delete("Claude Max"), window.__shot.tell())`);
      }

      // ---------------------------------------------------------------- Antigravity, leased from pill-router
      // A sign-in leased turn by turn from pill-router's grant broker, beside the seed's own Antigravity sign-in: the
      // leased one is the harness's (signInOf puts it first), with nothing to sign in to or out of here, so Manage
      // account stands alone in the panel's foot, its one way to the account's own page.
      const LEASED = "pill-router-antigravity";
      await app.run(`(window.__shot.account(${J(LEASED)}, ${J(leasedAntigravity)}), window.__shot.auth.antigravity = { mode: "account", account: ${J(LEASED)} }, window.__shot.tell())`);
      await go("/settings/models/antigravity", harnessPage("Antigravity"));
      await toAccount();
      await app.until(`!!${btn(acct, "Manage account")}`, 8_000).catch(() => null);
      await state("Settings > Models > Antigravity", "antigravity-leased", (f) => [
        [`Via pill-router (said: ${J(f.status)})`, f.status === "Via pill-router" && !f.statusBad],
        ["its On switch", f.onSwitch],
        ["Manage account alone: no Sign in again, Sign out or Remove", f.manage && !f.signInAgain && !f.signOut && !f.remove && !f.signIn],
        [`Manage account's name starts with its words (named: ${J(f.manageNames)})`, f.manageNames.length === 1 && f.manageNames[0] === "Manage account: Antigravity"],
        ["no model list in the panel", !f.models],
      ]);
      await app.run(`${btn(acct, "Manage account")}?.click()`);
      await app.until(`location.hash === ${J(`#/settings/models/provider/${LEASED}`)} && !!document.querySelector('.us-page .acx-models-sec .acx-models')`, 10_000).catch(() => null);
      await state("Settings > Models > Antigravity > Account", "antigravity-leased-account-page", (f) => [
        [`the account's own page (at ${f.hash})`, f.hash === `#/settings/models/provider/${LEASED}`],
        ["Account, then Models in a section of its own", f.acctSec && f.acctModels && f.modelsAfterAccount && f.sections === 1],
        ["its models, never refreshed here", /Gemini 3 Pro|gemini-3-pro/.test(f.text) && !f.refresh],
        ["Via pill-router and its On switch, no Manage account, no Sign out", f.status === "Via pill-router" && f.onSwitch && !f.manage && !f.signOut && !f.signInAgain],
      ]);
      await app.run(`(window.__shot.account(${J(LEASED)}, null), delete window.__shot.auth.antigravity, window.__shot.tell())`);

      // ---------------------------------------------------------------- Onboarding > Harnesses
      if (vp.name !== "834x1194-coarse") {
        await app.run(`(window.__shot.account("opencode", null), window.__shot.account("muse", null), window.__shot.auth.opencode = { mode: "account" }, window.__shot.auth.muse = { mode: "account" }, window.__shot.tell())`);
        for (const h of ["opencode", "muse"]) {
          await go("/onboarding/harnesses", `!!document.querySelector('.onb .onb-hr[data-harness=${h}]')`);
          await app.run(`(() => { const b = document.querySelector('.onb .onb-hr[data-harness=${h}] .onb-hb'); if (b.getAttribute('aria-expanded') !== 'true') b.click(); b.closest('.onb-hr').scrollIntoView({ block: 'start' }); return true; })()`);
          await app.until(`!!document.querySelector('.onb .onb-hr[data-harness=${h}] .acx-acct')`, 8_000).catch(() => null);
          const label = h === "opencode" ? "OpenCode" : "Muse Code";
          await state("Onboarding > Harnesses", `onboarding-${h}`, (f) => [
            ["its account panel", !!f.status],
            ["one sign-in at the hub", !f.nodePanel],
            ["no Models, no Sign out before signing in", !f.models && !f.signOut],
            ["no Manage account in onboarding", !f.manage],
            [`${label} signs in at the hub`, !/Signs in on each machine/.test(f.text)],
          ]);
        }
      }
    }
  }
} finally {
  await app.close();
  router.close();
}

writeFileSync(join(out, "manifest.json"), JSON.stringify({ taken: new Date().toISOString(), viewports: VIEWPORTS, modes: MODES, states: manifest, failures }, null, 2));
const md = [
  "# OpenCode accounts and one sign-in at the hub: screenshots",
  "",
  `Viewports: ${VIEWPORTS.map((v) => v.name).join(", ")}. Themes: Ink, Paper. ${manifest.length} states, ${manifest.reduce((n, s) => n + s.files.length, 0)} pictures, ${failures.length} failed checks.`,
  "",
  "| Route | State | Viewport | Theme | Pictures | Checks |",
  "|---|---|---|---|---|---|",
  ...manifest.map((s) => `| ${s.route} | ${s.state} | ${s.viewport} | ${s.theme} | ${s.files.join(", ")} | ${s.failed.length ? `FAIL: ${s.failed.join("; ")}` : "ok"} |`),
  "",
];
writeFileSync(join(out, "manifest.md"), md.join("\n"));
console.log(`${manifest.length} states, ${failures.length} failed checks; shots in ${out}`);
process.exit(failures.length ? 1 : 0);
