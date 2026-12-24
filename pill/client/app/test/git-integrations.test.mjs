// Git in Integrations (spec A.8, contract "Git integrations") against a real
// hub: the guided wizard, at its address, for a self-hosted GitLab signing in by SSO, its
// address checked here before it is sent, its token pasted in a password
// field, the live `git.verify` called with the account as `git_account.add`
// would take it (the token as `token`, never as a secret's name), its answer
// said in plain words with Save held back; the account saved, its token kept
// by the hub under a name of its own and never in the record or on screen,
// and replaced from Edit the same way; and nothing overflowing at phone width.
//
// Standalone Git settings are retired (INTEGRATIONS_UNIFIED_SPEC 2, 7.2): GitHub and GitLab profiles carry it, so
// Integrations' first page no longer lists Git accounts or what the machines' CLIs are signed in to (`git.detect`).
// The wizard's and an account's addresses (`…/integrations/git/add/<step>`, `…/integrations/git/<account>`) still
// open their pages, which this suite keeps checking.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const step = (what) => console.log(`step: ${what}`);
const btn = (within, words) => `[...document.querySelectorAll(${J(`${within} button`)})].find((b) => b.textContent.trim() === ${J(words)})`;
// The wizard is a page of its own now (`#/settings/integrations/git/add/<step>`, UNIFIED_SPEC 7.12), not a drawer.
const DR = ".us-page";
/** Opens a Settings address (`#/settings/<area>/<path>`, UNIFIED_SPEC 7.12) and waits for its page's name. */
async function openSettings(app, area, ...path) {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: ${J(area)}${path.length ? `, path: ${J(path)}` : ""} } })`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 15_000);
}
/** The wizard's choices: flat ledger rows (`.gw-opt`), each named by its `.us-row-n`. */
const OPT = `${DR} .gw-opt .us-row-n`;
/** Picks the wizard's option by its title. */
const pick = (title) => `[...document.querySelectorAll('${DR} .gw-opt')].find((l) => l.querySelector('.us-row-n')?.textContent === ${J(title)}).querySelector('input').click()`;
/** Types into the wizard's field by its label. */
const type = (label, value) => `(() => {
  const row = [...document.querySelectorAll('${DR} .stfr')].find((r) => r.querySelector('.kl')?.textContent.trim() === ${J(label)});
  const input = row.querySelector('input');
  input.value = ${J(value)};
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`;
/** The wizard's footer: the kit's buttons on the column's start edge. */
const ACTS = `${DR} .gw-acts`;
const continueOn = `(${btn(ACTS, "Continue")})`;
/** What the live check says, one unboxed line, and the summary rows under it. */
const STATUS = `${DR} .gw-status`;
const SUM = `${DR} section[data-sec-name="Check"] .us-rows`;
/** A finger: touch on, and nothing that hovers (an iPad, a phone). */
async function coarse(app, on) {
  await app.send("Emulation.setTouchEmulationEnabled", on ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: on ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
}
/** The wizard's ledger sections, by name, in order. */
const SECS = `[...document.querySelectorAll('${DR} .gwz > section.us-sec')].map((x) => x.dataset.secName)`;
/** Whether nothing on the page is wider than the window (what a sideways strip, [data-scroll-x], holds scrolls in it). */
const OVER = `(() => {
  const root = document.querySelector('.us-page .us-col');
  const wide = [...root.querySelectorAll('*')].filter((e) => e.getClientRects().length && !e.parentElement?.closest('[data-scroll-x]') && e.getBoundingClientRect().right > window.innerWidth + 1).map((e) => e.className || e.tagName);
  return { doc: document.documentElement.scrollWidth - window.innerWidth, wide: wide.slice(0, 5) };
})()`;
/** None of the Places drawer's parts in the wizard (N2). */
const LEGACY = `${DR} .us-col :is(.pdb, .pwz, .pwzs, .popts, .popt, .gwck, .gwsum, .pdf, .btn, .lk)`;

test("Git: the wizard's self-hosted GitLab over SSO checked live, at its address; the account's page; nothing on the first page", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await app.run(`(() => {
      const p = __pill.the();
      const real = p.read.bind(p);
      window.__reads = [];
      p.read = (name, args) => {
        window.__reads.push({ name, args });
        if (name === "git.verify" && window.__verifyOk) return Promise.resolve({ ok: true, state: "ok", reason: null, checked: "forge" });
        return real(name, args);
      };
      return true;
    })()`);
    step("Integrations' first page: no Git accounts and no CLI detection of its own (retired, spec 2 and 7.2)");
    await openSettings(app, "integrations");
    // Direction C: the tabs and their panel (Connected first while anything is connected).
    await app.until(`!!document.querySelector('.us-page #um-int-shelf')`, 15_000);
    assert.equal(await app.run(`!!document.querySelector('.us-page .gitp, .us-page .gdt, .us-page .us-sec[data-sec-name="Git accounts"]')`), false, "a Git section on the first page");
    assert.equal(await app.run(`window.__reads.some((r) => r.name === 'git.detect')`), false, "the first page asks the machines for their CLIs");

    step("the wizard: GitLab, self-hosted, a bad address held back in words");
    // The wizard at its first step's address (a way in kept from before Wave B).
    await openSettings(app, "integrations", "git", "add", "forge");
    await app.until(`location.hash === '#/settings/integrations/git/add/forge' && !!document.querySelector('${DR} .gwz')`);
    // GitHub is github.com only: no Self-hosted to pick. GitLab offers both; Forgejo is self-hosted.
    assert.equal(await app.run(`[...document.querySelectorAll('${OPT}')].some((b) => b.textContent === 'Self-hosted')`), false, "GitHub offers Self-hosted");
    await app.run(pick("GitLab"));
    await app.until(`[...document.querySelectorAll('${OPT}')].some((b) => b.textContent === 'gitlab.com')`);
    await app.run(pick("Self-hosted"));
    await app.until(`[...document.querySelectorAll('${DR} .stfr .kl')].some((k) => k.textContent.trim() === 'Address')`);
    await app.run(type("Address", "http://gitlab.example.com"));
    await app.until(`document.querySelector('${DR} .gwwhy')?.textContent === 'Start with https://'`);
    assert.equal(await app.run(`${continueOn}.disabled`), true);
    // The address's fault is its field's: invalid, and described by the line that says why.
    const addr = `[...document.querySelectorAll('${DR} .stfr')].find((r) => r.querySelector('.kl')?.textContent.trim() === 'Address').querySelector('input')`;
    assert.deepEqual(await app.run(`(() => { const i = ${addr}; const w = document.getElementById(i.getAttribute('aria-describedby') ?? ''); return [i.getAttribute('aria-invalid'), w?.classList.contains('gwwhy') ?? false, w?.textContent]; })()`), ["true", true, "Start with https://"]);
    await app.run(type("Address", "https://me@gitlab.example.com"));
    await app.until(`document.querySelector('${DR} .gwwhy')?.textContent === 'Leave out the sign-in'`);
    await app.run(type("Address", "https://gitlab.example.com/"));
    await app.until(`!document.querySelector('${DR} .gwwhy') && !${continueOn}.disabled`);
    assert.deepEqual(await app.run(`[${addr}.getAttribute('aria-invalid'), ${addr}.getAttribute('aria-describedby')]`), [null, null], "a good address is no longer faulted");
    // N2: the steps a flat strip of words, each step's parts ledger sections, none of the Places drawer's parts.
    assert.deepEqual(await app.run(SECS), ["Forge", "Host", "Server"]);
    assert.equal(await app.run(`document.querySelectorAll(${J(LEGACY)}).length`), 0, "no Places drawer part in the wizard");
    assert.equal(await app.run(`document.querySelector('${DR} .gw-steps [aria-current=step]')?.textContent`), "Forge");
    assert.equal(await app.run(`[...document.querySelectorAll('${ACTS} button')].every((b) => b.classList.contains('u-btn'))`), true, "the kit's buttons");
    assert.equal(await app.run(`(() => { const c = getComputedStyle(document.querySelector('${DR} .gw-opt')); return c.backgroundColor === 'rgba(0, 0, 0, 0)' && c.borderTopWidth === '0px' && c.borderTopLeftRadius === '0px'; })()`), true, "a choice is a flat row: no fill, no box");
    await app.run(`${continueOn}.focus(); ${continueOn}.click()`);

    step("signs in by SSO: the token pasted in a password field, no secret's name asked for");
    const TOKEN = "glsso-pasted-0123456789-never-kept-here";
    await app.until(`[...document.querySelectorAll('${OPT}')].some((b) => b.textContent === 'SSO')`);
    // Continue, disabled until a login is typed, hands the keyboard to the new step's first section, never to the page.
    await app.until(`document.activeElement?.matches('${DR} section[data-sec-name="Signs in with"] h2')`, 5000);
    // A step done is said, not only drawn: its check is hidden from a screen reader, its "done" is not.
    assert.equal(await app.run(`[...document.querySelector('${DR} .gw-steps .done').childNodes].filter((n) => n.nodeType === 1 && !n.closest('[aria-hidden=true]')).map((n) => n.textContent).join('')`), "Forge, done");
    await app.run(pick("SSO"));
    await app.until(`[...document.querySelectorAll('${DR} .stfr .kl')].some((k) => k.textContent.trim() === 'Token')`);
    const labels = await app.run(`[...document.querySelectorAll('${DR} .stfr .kl')].map((k) => k.textContent.trim())`);
    assert.deepEqual(labels, ["Login", "Token"]);
    assert.equal(await app.run(`[...document.querySelectorAll('${DR} .stfr')].find((r) => r.querySelector('.kl')?.textContent.trim() === 'Token').querySelector('input').type`), "password");
    assert.doesNotMatch(await app.run(`document.querySelector('${DR} .gwz').textContent`), /Kept as|git:/);
    await app.run(pick("Token"));
    await app.until(`[...document.querySelectorAll('${DR} .stfr .kl')].some((k) => k.textContent.trim() === 'Personal access token')`);
    await app.run(pick("SSO"));
    await app.until(`[...document.querySelectorAll('${DR} .stfr .kl')].some((k) => k.textContent.trim() === 'Token')`);
    await app.run(type("Login", "sam"));
    assert.deepEqual(await app.run(SECS), ["Signs in with", "Account"]);
    assert.equal(await app.run(`document.querySelectorAll(${J(LEGACY)}).length`), 0, "no Places drawer part at sign-in");
    assert.equal(await app.run(`document.querySelectorAll('${DR} .gw-steps .done .ic').length`), 1, "the step done is checked");
    assert.equal(await app.run(`${continueOn}.disabled`), true, "a token is needed");
    await app.run(type("Token", TOKEN));
    await app.until(`!${continueOn}.disabled`);
    await app.run(`${continueOn}.focus(); ${continueOn}.click()`);

    step("git.verify is asked with the account as git_account.add would take it, the token as token, and answers in plain words");
    await app.until(`window.__reads.some((r) => r.name === 'git.verify')`);
    const asked = await app.run(`window.__reads.filter((r) => r.name === 'git.verify').at(-1).args`);
    assert.deepEqual(asked, { forge: "gitlab", host: "gitlab.example.com", base_url: "https://gitlab.example.com", login: "sam", sign_in: { kind: "app", secret_ref: "", how: "sso" }, token: TOKEN });
    await app.until(`!!document.querySelector('${STATUS}.bad')`, 30_000);
    const said = await app.run(`document.querySelector('${STATUS}').textContent.trim()`);
    assert.ok(said.length > 0);
    assert.doesNotMatch(said, /`|secret_ref|git\.verify|git:|glsso/);
    assert.equal(await app.run(`(${btn(ACTS, "Save")}).disabled`), true, "Save waits for a passing check");
    // Continue turned into a disabled Save: the keyboard is on the check, never dropped to the page.
    assert.equal(await app.run(`document.activeElement?.matches('${DR} section[data-sec-name="Check"] h2') ?? false`), true, "the focus follows into Check");
    assert.deepEqual(await app.run(SECS), ["Check"]);
    assert.equal(await app.run(`document.querySelectorAll(${J(LEGACY)}).length`), 0, "no Places drawer part at the check");
    assert.equal(await app.run(`document.querySelector('${STATUS}').getAttribute('role')`), "status");
    assert.equal(await app.run(`(() => { const c = getComputedStyle(document.querySelector('${STATUS}')); return c.backgroundColor === 'rgba(0, 0, 0, 0)' && c.borderTopLeftRadius === '0px'; })()`), true, "what the check says is one unboxed line");
    assert.equal(await app.run(`[...document.querySelectorAll('${DR} section[data-sec-name="Check"] button')].find((b) => b.textContent.trim() === 'Check again')?.className`), "u-btn");
    const sum = await app.run(`document.querySelector('${SUM}').textContent`);
    assert.match(sum, /GitLab, gitlab\.example\.com/);
    assert.match(sum, /Signs in\s*SSO\s*$/);
    assert.doesNotMatch(sum, /kept as|git:|glsso/i);
    assert.equal(rows(app.hub, "git_account").some((g) => g.login === "sam"), false, "nothing is written by a check");

    step("Back keeps what was typed");
    await app.run(`(${btn(ACTS, "Back")}).click()`);
    await app.until(`[...document.querySelectorAll('${DR} .stfr input')].some((i) => i.type === 'password' && i.value === ${J(TOKEN)})`);
    await app.run(`${continueOn}.click()`);
    await app.until(`!!document.querySelector('${STATUS}.bad')`, 30_000);

    step("a passing check, then Save: the token kept by the hub under a git: name of its own, never in the record");
    // The forge at gitlab.example.com is not reachable from here: the check is answered as passing, past the hub's.
    await app.run(`window.__verifyOk = true`);
    await app.run(`[...document.querySelectorAll('${DR} button')].find((b) => b.textContent.trim() === 'Check again').click()`);
    await app.until(`!!document.querySelector('${STATUS}.ok') && !(${btn(ACTS, "Save")}).disabled`, 30_000);
    await app.run(`(${btn(ACTS, "Save")}).click()`);
    await app.until(`!document.querySelector('${DR} .gwz') && location.hash === '#/settings/integrations'`, 15_000);
    const sam = rows(app.hub, "git_account").find((g) => g.login === "sam");
    assert.ok(sam, "the account is added");
    assert.equal(sam.sign_in.kind, "app");
    assert.equal(sam.sign_in.how, "sso");
    assert.match(sam.sign_in.secret_ref, /^git:/, "kept under a name the hub picked");
    assert.doesNotMatch(J(sam), /glsso/, "the token is not in the record");
    await app.run(`window.__verifyOk = false`);

    step("its page, at its address, says how it signs in, never the secret's name; the token shown as kept, a paste replaces it");
    // The first page lists no Git accounts now (spec 2): the account's own page opens at its address,
    // `#/settings/integrations/git/<account>`, titled by its name.
    await openSettings(app, "integrations", "git", sam.id);
    await app.until(`document.querySelector('.us-page #us-t')?.textContent === 'sam on gitlab.example.com' && location.hash === '#/settings/integrations/git/' + ${J(sam.id)}`, 15_000);
    const rowText = await app.run(`document.querySelector('.us-page .u-body').textContent`);
    assert.match(rowText, /SSO/);
    assert.doesNotMatch(rowText, /kept as|git:|glsso/i);
    // How it signs in is its own page now (Settings 10): the "Signs in" row leads to `/connection`, its fields there.
    await app.run(`[...document.querySelectorAll('.us-page .us-rows button.us-row')].find((b) => b.querySelector('.us-row-n')?.textContent === 'Signs in').click()`);
    await app.until(`document.querySelector('.us-page #us-t')?.textContent === 'Connection'`);
    const samPage = `document.querySelector('.us-page .u-body')`;
    assert.ok(await app.run(`!!${samPage}.querySelector('form[aria-label="Change sam"]')`), "the connection's fields on the page");
    const tokenIn = `[...${samPage}.querySelectorAll('.stfr')].find((r) => r.querySelector('.kl')?.textContent.trim() === 'Token')?.querySelector('input')`;
    await app.until(`!!${tokenIn}`);
    assert.deepEqual(await app.run(`({ type: ${tokenIn}.type, value: ${tokenIn}.value, placeholder: ${tokenIn}.placeholder })`), { type: "password", value: "", placeholder: "Saved. Paste to replace" });
    const NEW = "glsso-replaced-9876543210-never-kept-here";
    await app.run(`(() => { const i = ${tokenIn}; i.value = ${J(NEW)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const kept = sam.sign_in.secret_ref;
    await app.run(`[...${samPage}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save').click()`);
    await app.until(`${tokenIn}?.value === ""`, 15_000);
    const replaced = rows(app.hub, "git_account").find((g) => g.login === "sam");
    assert.match(replaced.sign_in.secret_ref, /^git:/);
    assert.doesNotMatch(J(replaced), /glsso/, "the new token is not in the record");
    console.log(`kept as ${kept}, then ${replaced.sign_in.secret_ref}`);

    step("plain words, and nothing overflowing at phone width: the account's page and Integrations' first page");
    const page = `(document.querySelector('.us-page .u-body') ?? document.querySelector('.us-page'))`;
    for (const at of [["git", sam.id], []]) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false });
      await openSettings(app, "integrations", ...at);
      await new Promise((r) => setTimeout(r, 400));
      assert.doesNotMatch(await app.run(`${page}.textContent`), /·|nod_[0-9A-Z]{26}|gac?_[0-9A-Z]{26}/, J(at));
      await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await openSettings(app, "integrations", ...at);
      await new Promise((r) => setTimeout(r, 400));
      const over = await app.run(`(() => {
        const root = ${page};
        const wide = [...root.querySelectorAll('*')].filter((e) => e.getClientRects().length && !e.parentElement?.closest('[data-scroll-x]') && e.getBoundingClientRect().right > window.innerWidth + 1).map((e) => e.className || e.tagName);
        return { doc: document.documentElement.scrollWidth - window.innerWidth, wide: wide.slice(0, 5) };
      })()`);
      assert.ok(over.doc <= 0, `the page is wider than the phone: ${J(at)} ${J(over)}`);
      assert.deepEqual(over.wide, [], J(at));
    }

    step("the wizard at phone width: GitLab self-hosted, nothing wider than the phone");
    await openSettings(app, "integrations", "git", "add", "forge");
    await app.until(`!!document.querySelector('${DR} .gwz')`, 10_000);
    await app.run(pick("GitLab"));
    await app.until(`[...document.querySelectorAll('${OPT}')].some((b) => b.textContent === 'Self-hosted')`);
    await app.run(pick("Self-hosted"));
    await app.until(`[...document.querySelectorAll('${DR} .stfr .kl')].some((k) => k.textContent.trim() === 'Address')`);
    await new Promise((r) => setTimeout(r, 300));
    const wiz = await app.run(OVER);
    assert.ok(wiz.doc <= 0, `the wizard is wider than the phone: ${J(wiz)}`);
    assert.deepEqual(wiz.wide, []);
    assert.equal(await app.run(`[...document.querySelectorAll('${DR} .gw-opt')].every((l) => l.getBoundingClientRect().height >= 44)`), true, "a choice is a finger's 44 at least");
    // Its parts start on the column's start edge: the strip, the choices, the field, the footer.
    const edges = await app.run(`(() => {
      const col = document.querySelector('.us-page .us-col').getBoundingClientRect().left;
      return ['.gw-steps', '.gw-opt', '.stfr .fld', '.gw-acts .u-btn'].map((q) => Math.round(document.querySelector('${DR} ' + q).getBoundingClientRect().left - col));
    })()`);
    // The choices stand on the phone's panel, 16px in, on the edge every row's words keep.
    assert.deepEqual(edges, [0, 16, 0, 0], `start edges: ${J(edges)}`);

    step("a check that checked nothing: Save without a check, a finger's 44 tall, flush with the column and Check again");
    await app.run(`(() => {
      const p = __pill.the();
      const was = p.read;
      p.read = (name, args) => name === "git.verify" ? Promise.resolve({ ok: false, state: "failing", reason: "no forge shape for this host", checked: "nothing" }) : was(name, args);
      return true;
    })()`);
    const nothingAt = async (where) => {
      await openSettings(app, "integrations", "git", "add", "forge");
      await app.until(`!!document.querySelector('${DR} .gwz') && !!document.querySelector('${DR} .gw-opt')`, 10_000);
      await app.run(pick("GitLab"));
      await app.until(`[...document.querySelectorAll('${OPT}')].some((b) => b.textContent === 'Self-hosted')`);
      await app.run(pick("Self-hosted"));
      await app.until(`[...document.querySelectorAll('${DR} .stfr .kl')].some((k) => k.textContent.trim() === 'Address')`);
      await app.run(type("Address", "https://git.example.com"));
      await app.until(`!${continueOn}.disabled`);
      await app.run(`${continueOn}.click()`);
      await app.until(`location.hash.endsWith('/add/sign-in')`);
      await app.run(pick("Token"));
      await app.until(`[...document.querySelectorAll('${DR} .stfr .kl')].some((k) => k.textContent.trim() === 'Personal access token')`);
      await app.run(type("Login", "sam"));
      await app.run(type("Personal access token", "glpat-not-kept-0123456789"));
      await app.until(`!${continueOn}.disabled`);
      await app.run(`${continueOn}.click()`);
      await app.until(`!!document.querySelector('${DR} .gwun') && !!${btn(`${DR} section[data-sec-name="Check"]`, "Check again")}`, 15_000);
      await new Promise((r) => setTimeout(r, 300));
      const m = await app.run(`(() => {
        const col = document.querySelector('.us-page .us-col').getBoundingClientRect().left;
        const un = document.querySelector('${DR} .gwun').getBoundingClientRect();
        const again = (${btn(`${DR} section[data-sec-name="Check"]`, "Check again")}).getBoundingClientRect();
        return { h: un.height, left: Math.round(un.left - col), again: Math.round(again.left - col), words: document.querySelector('${DR} .gwun').textContent.trim() };
      })()`);
      assert.equal(m.words, "Save without a check", where);
      assert.ok(m.h >= 44, `${where}: Save without a check is ${m.h}px tall ${J(m)}`);
      assert.deepEqual([m.left, m.again], [0, 0], `${where}: off the column's start edge ${J(m)}`);
      // Ticked, Save may go without a check.
      assert.equal(await app.run(`(${btn(ACTS, "Save")}).disabled`), true, where);
      await app.run(`document.querySelector('${DR} .gwun input').click()`);
      await app.until(`!(${btn(ACTS, "Save")}).disabled`);
      // Out the way it came: Back to the start, then Cancel, nothing saved.
      await app.run(`(${btn(ACTS, "Back")}).click()`);
      await app.until(`location.hash.endsWith('/add/sign-in')`);
      await app.run(`(${btn(ACTS, "Back")}).click()`);
      await app.until(`location.hash.endsWith('/add/forge')`);
      await app.run(`(${btn(ACTS, "Cancel")}).click()`);
      await app.until(`location.hash === '#/settings/integrations'`);
    };
    await coarse(app, true);
    await nothingAt("390x844 coarse");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 834, height: 1194, deviceScaleFactor: 0, mobile: false });
    await nothingAt("834x1194 coarse");
    assert.equal(rows(app.hub, "git_account").some((g) => g.base_url === "https://git.example.com"), false, "nothing saved");
  } finally {
    await app.close();
  }
});
