// Pictures of the Git add wizard (`#/settings/integrations/git/add/<step>`), an account's Access, and Memory's pages,
// for looking at by eye: the UI quality gate's screenshot pack (engineering/ui-quality-gate, Layer 3) for
// itm_01M9VH9508W0RFJYXZPR9SXCFF. Every step of the wizard and each of its states, at desktop (1440x900, a mouse),
// tablet (834x1194, a finger) and phone (390x844, a finger), in Ink and Paper. Not a test: it says what it could not
// reach and goes on, and exits 1 only when nothing at all was taken.
//
//   CHROME=… node test/git-add-detailparts-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const root = resolve(process.argv[2] ?? "git-add-shots");
const out = join(root, "png");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const missed = [];
const taken = [];
const notes = [];

const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    try {
      return JSON.parse(String(e.stdout || "{}") || "{}");
    } catch {
      return { ok: false, error: String(e.stderr || e.message).slice(0, 300) };
    }
  }
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const PAGE = `!!document.querySelector('.us-page #us-t')?.textContent`;
const DR = ".us-page";
const settings = (app, area, ...path) => app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: ${J(area)}${path.length ? `, path: ${J(path)}` : ""} } })`);
const pick = (app, title) => app.run(`(() => { const l = [...document.querySelectorAll('${DR} .gw-opt')].find((l) => l.querySelector('.us-row-n')?.textContent === ${J(title)}); if (!l) return false; l.querySelector('input').click(); return true; })()`);
const type = (app, label, value) =>
  app.run(`(() => {
    const row = [...document.querySelectorAll('${DR} .stfr')].find((r) => r.querySelector('.kl')?.textContent.trim() === ${J(label)});
    const input = row?.querySelector('input');
    if (!input) return false;
    input.value = ${J(value)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
const press = (app, scope, words) => app.run(`(() => { const b = [...document.querySelectorAll(${J(`${scope} button`)})].find((b) => b.textContent.trim() === ${J(words)}); if (!b || b.disabled) return false; b.click(); return true; })()`);

async function coarse(app, on) {
  await app.send("Emulation.setTouchEmulationEnabled", on ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: on ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
}
async function at(app, width, height, mode, finger) {
  await coarse(app, finger);
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= 600 });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
}

async function shot(app, name, ready, tag) {
  try {
    if (ready) await app.until(ready, 12_000);
    await wait(450);
    const file = join(out, `${name}-${tag}.png`);
    await app.shot(file);
    taken.push(file);
  } catch (e) {
    missed.push(`${name}-${tag}: ${String(e.message ?? e).slice(0, 200)}`);
  }
}
/** What a view says of itself beside its picture: overflow and the start edges the gate looks at. */
async function measure(app, name, tag) {
  const m = await app.run(`(() => {
    const col = document.querySelector('.us-page .us-col')?.getBoundingClientRect();
    if (!col) return null;
    const left = (q) => { const e = document.querySelector('.us-page ' + q); return e && e.getClientRects().length ? Math.round((e.getBoundingClientRect().left - col.left) * 10) / 10 : null; };
    const wide = [...document.querySelectorAll('.us-page .us-col *')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().right > window.innerWidth + 1).map((e) => String(e.className || e.tagName)).slice(0, 5);
    return { overflow: document.documentElement.scrollWidth - window.innerWidth, wide, steps: left('.gw-steps'), opt: left('.gw-opt'), field: left('.stfr .fld'), acts: left('.gw-acts .u-btn'), chip: left('.dsa .pks .chip'), select: left('.dsa .stf .sel select'), optH: (() => { const o = document.querySelector('.us-page .gw-opt'); return o ? Math.round(o.getBoundingClientRect().height) : null; })(), unchecked: (() => { const o = document.querySelector('.us-page .gwun'); return o ? Math.round(o.getBoundingClientRect().height) : null; })(), plusRows: [...document.querySelectorAll('.us-page .us-sec > .us-row.us-add')].filter((b) => b.getClientRects().length).map((b) => [b.textContent.trim(), !!b.querySelector('.ic')]) };
  })()`);
  notes.push({ view: `${name}-${tag}`, ...m });
}

/** How git.verify answers in this run: failing, passing, or "nothing was checked" (a CLI the hub cannot reach). */
const verifyAs = (app, how) => app.run(`window.__verifyAs = ${J(how)}; true`);

async function walk(app, tag, w) {
  // The wizard's answers are the hub's for the first look (it fails: no forge at that address), then held.
  await app.run(`(() => {
    const p = __pill.the();
    if (p.__shotsWrapped) return true;
    const real = p.read.bind(p);
    p.read = (name, args) => {
      if (name === "git.verify" && window.__verifyAs === "ok") return Promise.resolve({ ok: true, state: "ok", reason: null, checked: "forge" });
      // The CLI the summary names: GitLab's glab on the first machine by name.
      if (name === "git.verify" && window.__verifyAs === "nothing") return Promise.resolve({ ok: false, state: "failing", reason: "glab on Home server is not connected", checked: "nothing" });
      return real(name, args);
    };
    p.__shotsWrapped = true;
    return true;
  })()`);
  await verifyAs(app, "hub");
  const WIZ = `${PAGE} && !!document.querySelector('${DR} .gwz')`;

  // forge: GitHub, the default.
  await settings(app, "integrations", "git", "add", "forge");
  await shot(app, "git-add-forge-github", WIZ, tag);
  await measure(app, "git-add-forge-github", tag);
  // forge: GitLab, self-hosted, an address held back in words.
  await pick(app, "GitLab");
  await shot(app, "git-add-forge-gitlab", `[...document.querySelectorAll('${DR} .gw-opt .us-row-n')].some((n) => n.textContent === 'Self-hosted')`, tag);
  await pick(app, "Self-hosted");
  await app.until(`[...document.querySelectorAll('${DR} .stfr .kl')].some((k) => k.textContent.trim() === 'Address')`, 8000).catch(() => {});
  await type(app, "Address", "http://gitlab.example.com");
  await shot(app, "git-add-forge-selfhosted-error", `!!document.querySelector('${DR} .gwwhy')`, tag);
  await type(app, "Address", "https://gitlab.example.com");
  await shot(app, "git-add-forge-selfhosted-ok", `!document.querySelector('${DR} .gwwhy')`, tag);
  await measure(app, "git-add-forge-selfhosted-ok", tag);
  if (!(await press(app, `${DR} .gw-acts`, "Continue"))) missed.push(`git-add-sign-in-${tag}: Continue held`);

  // sign-in: a CLI on a machine (the default), then a token by SSO.
  await shot(app, "git-add-signin-cli", `location.hash.endsWith('/git/add/sign-in') && [...document.querySelectorAll('${DR} .stfr .kl')].some((k) => k.textContent.trim() === 'Machine')`, tag);
  await measure(app, "git-add-signin-cli", tag);
  await pick(app, "SSO");
  await type(app, "Login", "sam");
  await app.until(`[...document.querySelectorAll('${DR} .stfr .kl')].some((k) => k.textContent.trim() === 'Token')`, 8000).catch(() => {});
  await type(app, "Token", "glsso-shots-0123456789");
  await shot(app, "git-add-signin-sso", null, tag);

  // check: the hub's own answer (failing), then passing, then "nothing checked" with Save without a check.
  await press(app, `${DR} .gw-acts`, "Continue");
  await shot(app, "git-add-check-failing", `!!document.querySelector('${DR} .gw-status.bad')`, tag);
  await measure(app, "git-add-check-failing", tag);
  await verifyAs(app, "ok");
  await press(app, DR, "Check again");
  await shot(app, "git-add-check-ok", `!!document.querySelector('${DR} .gw-status.ok')`, tag);
  // Back to sign-in, a CLI again, and a check that could not reach it.
  await verifyAs(app, "nothing");
  await press(app, `${DR} .gw-acts`, "Back");
  await app.until(`location.hash.endsWith('/git/add/sign-in')`, 8000).catch(() => {});
  await pick(app, "CLI on a machine");
  await wait(200);
  await press(app, `${DR} .gw-acts`, "Continue");
  await shot(app, "git-add-check-nothing", `!!document.querySelector('${DR} .gwun')`, tag);
  await app.run(`document.querySelector('${DR} .gwun input')?.click(); true`);
  await shot(app, "git-add-check-nothing-ticked", `!!document.querySelector('${DR} .gwun input:checked')`, tag);
  await measure(app, "git-add-check-nothing", tag);
  await verifyAs(app, "hub");

  // An account's page, and its Access with picks (Personal & Home set to Some).
  await settings(app, "integrations", "git", w.git);
  await shot(app, "git-account", `${PAGE} && !!document.querySelector('.us-page .dsa')`, tag);
  await app.run(`(() => { const r = [...document.querySelectorAll('.us-page .dsa .stfr')].find((r) => r.querySelector(':scope>.ilb .kl')?.textContent.trim() === 'Personal & Home'); const s = r?.querySelector('select'); if (!s) return false; s.value = 'only'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await app.run(`document.querySelector('.us-page .dsa')?.scrollIntoView({ block: 'start' }); true`);
  await shot(app, "git-account-access-picks", `document.querySelectorAll('.us-page .dsa .pks .chip').length >= 1`, tag);
  await measure(app, "git-account-access-picks", tag);
  // A connection's page (Cliq-like, an integration of the member's own): the same Access.
  if (w.con) {
    await settings(app, "integrations", w.con);
    await app.until(PAGE, 10_000).catch(() => {});
    await app.run(`(() => { const r = [...document.querySelectorAll('.us-page .dsa .stfr')].find((r) => r.querySelector(':scope>.ilb .kl')?.textContent.trim() === 'Personal & Home'); const s = r?.querySelector('select'); if (!s) return false; s.value = 'only'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await app.run(`document.querySelector('.us-page .dsa')?.scrollIntoView({ block: 'start' }); true`);
    await shot(app, "connection-access-picks", `document.querySelectorAll('.us-page .dsa .pks .chip').length >= 1`, tag);
    await measure(app, "connection-access-picks", tag);
  }

  // Integrations' own page (Look again's section is retired there since Wave B; its sections' actions as they are).
  await settings(app, "integrations");
  await shot(app, "integrations", PAGE, tag);
  await measure(app, "integrations", tag);

  // Memory: Look again and Upload sessions (no plus on the phone), the upload page's one heading, search by dates.
  await settings(app, "memory");
  await shot(app, "memory", PAGE, tag);
  await measure(app, "memory", tag);
  await app.run(`(() => { const s = [...document.querySelectorAll('.us-page .us-sec')].find((s) => s.dataset.secName === 'Imported'); s?.scrollIntoView({ block: 'start' }); return !!s; })()`);
  await shot(app, "memory-imported", null, tag);
  await settings(app, "memory", "upload");
  await shot(app, "memory-upload", `${PAGE} && !!document.querySelector('.mmul')`, tag);
  await settings(app, "memory", "search");
  await app.until(`${PAGE} && !!document.querySelector('.mmqw')`, 10_000).catch(() => {});
  await app.run(`(() => { const b = [...document.querySelectorAll('.mmqw [role=radio], .mmqw button')].find((b) => /date/i.test(b.textContent)); b?.click(); return !!b; })()`);
  await shot(app, "memory-search-dates", `!!document.querySelector('.mmqds')`, tag);
  await measure(app, "memory-search-dates", tag);
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height });
  try {
    const nodes = rows(app.hub, "node").filter((n) => !n.revoked);
    const studio = nodes.find((n) => n.name === "Studio server") ?? nodes[0];
    const git = cmd(app.hub, "git_account.add", { forge: "github", host: "github.com", login: "octo", sign_in: { kind: "cli", node: studio.id, program: "gh" } });
    const made = cmd(app.hub, "connection.make", { name: "Deploy tool", runs_on: { on: "node", node: studio.id }, backend: { type: "cli", program: "deployctl" }, summary: "Ships builds to staging", declares: { reads: [], things: [], events: [], does: [], needs: [] } });
    const gitId = rows(app.hub, "git_account").find((g) => g.login === "octo")?.id;
    const conId = rows(app.hub, "connection").find((c) => c.name === "Deploy tool")?.id;
    console.log(`seed ${view}: git ${git.ok ? gitId : J(git).slice(0, 200)}, connection ${made.ok ? conId : J(made).slice(0, 200)}`);
    for (const mode of ["ink", "paper"]) {
      await at(app, width, height, mode, finger);
      await walk(app, `${view}-${mode}`, { git: gitId, con: conId });
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.stack ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(root, "notes.json"), J({ taken: taken.length, missed, notes }, null, 2));
console.log(`shots: ${taken.length} taken, ${missed.length} missed`);
for (const m of missed) console.log(`missed: ${m}`);
process.exit(taken.length ? 0 : 1);
