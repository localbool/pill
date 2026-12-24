// The Settings sections whose one action adds nothing (itm_01MAHKAQ42, waves/active #59744), each put up in the running
// app on the demo's hub: for the test (settings-phone-section-actions.test.mjs) and the pictures
// (settings-phone-section-actions-shots.mjs). What the hub can hold is put there by its own CLI (a skill, a password
// manager, a login's own access); what it cannot be asked for here is answered in the page: the sessions a machine
// holds, that a kept login came from the manager, the release feed, a release on offer, a Link account's wallet.

import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const J = JSON.stringify;

const COARSE = [
  { name: "hover", value: "none" },
  { name: "pointer", value: "coarse" },
  { name: "any-hover", value: "none" },
  { name: "any-pointer", value: "coarse" },
];
const FINE = [
  { name: "hover", value: "hover" },
  { name: "pointer", value: "fine" },
  { name: "any-hover", value: "hover" },
  { name: "any-pointer", value: "fine" },
];
export const VIEWS = {
  desktop: { width: 1440, height: 900, finger: false },
  tablet: { width: 834, height: 1194, finger: true },
  phone: { width: 390, height: 844, finger: true },
};
export const MODES = { dark: "ink", light: "paper" };

const SKILL = "release-notes";
const LOGIN = "GITHUB_LOGIN";
/** A path no cell holds whole: its middle goes, its last part stays. */
export const LONG_PATH = "reference/examples/earlier-releases/2026/december/for-the-people-who-run-their-own-machines/what-changed-and-why.md";

const cmd = (hub, name, args) => {
  let out;
  try {
    out = JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub], { stdio: ["ignore", "pipe", "pipe"] }).toString());
  } catch (e) {
    throw new Error(`${name}: ${`${e.stdout ?? ""}${e.stderr ?? ""}`.slice(0, 400)}`);
  }
  if (out?.ok === false) throw new Error(`${name}: ${J(out).slice(0, 400)}`);
  return out;
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const item = (id, title, description) => ({ id, title, description });
const FEED = {
  schema: 1,
  channel: "stable",
  current_version: "1.6.0",
  releases: [
    {
      version: "1.6.0",
      released_at: "2026-12-09",
      title: "Calmer threads",
      summary: "Threads switch faster and settle quietly when work is done.",
      highlights: [item("fast", "Faster switching", "Threads open at once."), item("quiet", "Quiet settle", "Done work settles by itself.")],
      sections: [
        { id: "fixes", title: "Improvements & Fixes", items: [item("crash", "Sandbox crash", "Fixed."), item("reconnect", "Reconnect", "Back on its own.")] },
        { id: "agents", title: "Agents", items: [item("steer", "Steer", "Steer a running turn.")] },
        { id: "files", title: "Files", items: [item("goto", "Quick go-to", "Jump to any file.")] },
      ],
    },
  ],
};

/** The app on a demo hub that offers password manager sync, a skill, a manager and a login's own access in it. `signal`: a test's (`openApp`'s). */
export async function openWorld({ signal = null } = {}) {
  const was = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "vault_sync_ui" });
  let app;
  try {
    app = await openApp({ signal });
  } finally {
    if (was === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = was;
  }
  try {
    const guide = `# Release notes\n\nHow a release is told.\n\n${"- One line for each change a person can see.\n".repeat(120)}`;
    cmd(app.hub, "skill.create", {
      slug: SKILL,
      name: "Release notes",
      description: "Writes a release's notes from what was merged.",
      files: [
        { path: "SKILL.md", utf8: "---\nname: Release notes\ndescription: Writes a release's notes from what was merged.\n---\n\nRead `reference/voice.md` first.\n" },
        { path: "reference/voice.md", utf8: guide },
        // The widest a row's end is said ("100.0 KB, executable"), and a path longer than its cell on every frame.
        { path: "scripts/collect.sh", executable: true, utf8: `#!/bin/sh\ngit log --oneline "$1..HEAD"\n${"# one line of the script's own notes, kept with it\n".repeat(2047)}` },
        { path: LONG_PATH, utf8: "One release, told as it was.\n" },
      ],
    });
    cmd(app.hub, "vault.source_add", { provider: "bitwarden", label: "Team Bitwarden", locality: "hub", schedule: { every: "manual" }, credential: "demo-not-a-key" });
    const source = rows(app.hub, "workspace")[0]?.vault_sources?.[0]?.id;
    if (!source) throw new Error("no password manager on the workspace's row");
    cmd(app.hub, "secret.save", { name: LOGIN, kind: "password", label: "GitHub", value: J({ username: "ops@example.com", password: "demo-not-a-password", urls: ["https://github.com/login"] }) });
    // Its own access, over the manager's default: what "Reset to source default" is offered for.
    cmd(app.hub, "secret.set_policy", { secret: LOGIN, assistant: { mode: "blanket" } });
    const node = rows(app.hub, "node").find((n) => !n.revoked);
    if (!node) throw new Error("no paired machine");
    // Integrations: one signed in, one not yet, and a Link account with a wallet.
    for (const [integration_id, name, more] of [
      ["github", "Work", { account_label: "octo-work" }],
      ["gitlab", "Work", {}],
      ["stripe-link", "Personal", { account_label: "sam@example.com", provider: "payments_insights" }],
    ]) {
      cmd(app.hub, "integration.connect", { integration_id, default_node: node.id });
      cmd(app.hub, "integration.profile_add", { integration_id, name, capability_tier: "standard", ...more });
    }
    const signed = signInSeeded(HUB, app.hub, (p) => p.integration_id !== "gitlab");
    if (signed.refused.length) throw new Error(`not signed in: ${signed.refused.join("; ")}`);
    const link = rows(app.hub, "integration_profile").find((p) => p.integration_id === "stripe-link");
    app.stand = {
      wallet: {
        profiles: [
          {
            profile_id: link.id, slug: link.slug, name: link.name, account_label: "sam@example.com", auth_state: "ok", provider: "payments_insights", status: "ok", wallet_url: "https://app.link.com",
            payment_methods: [
              { id: "csmrpd_visa4242", kind: "card", brand: "visa", last4: "4242", exp_month: 4, exp_year: 2029, nickname: "Travel", is_default: true },
              { id: "csmrpd_bank6789", kind: "bank_account", bank_name: "First Harbor Bank", last4: "6789", account_type: "checking", is_default: false },
            ],
          },
        ],
      },
      detect: {
        machines: [{ node: node.id, name: node.name, connected: true, harnesses: [{ harness: "Claude Code", installed: true, sessions: { folder: "~/.claude/projects", exists: true, count: 1204, bytes: 1 << 20 } }] }],
        sessions: 1204,
        uploaded: 0,
        format: { files_most: 1 },
      },
      synced: { source_id: source, provider: "bitwarden", sync_state: "synced", synced_at: Date.now() - 720_000 },
    };
    return app;
  } catch (e) {
    await app.close();
    throw e;
  }
}

/** The page loaded afresh in a frame, a mode and a direction, with what the hub cannot hold answered in it. */
export async function frame(app, view, mode = "ink", dir = "ltr") {
  const { width, height, finger } = VIEWS[view];
  await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: finger ? COARSE : FINE });
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: view === "phone" });
  // Another document, never a hash moved in this one: the last frame's stand-ins go with it.
  await app.send("Page.navigate", { url: "about:blank" });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!__pill.the()?.status?.caughtUp && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`(() => {
    ${dir === "rtl" ? "document.documentElement.dir = 'rtl';" : ""}
    const p = __pill.the(), real = p.read.bind(p);
    window.__held = null;
    p.read = (name, args) => {
      if (name === 'memory.detect') return window.__hold ? new Promise((r) => (window.__held = () => r(${J(app.stand.detect)}))) : Promise.resolve(${J(app.stand.detect)});
      if (name === 'secrets.list') return real(name, args).then((a) => ({ ...a, secrets: a.secrets.map((x) => (x.name === ${J(LOGIN)} ? { ...x, ...${J(app.stand.synced)} } : x)) }));
      if (name === 'integration.wallet_list') return Promise.resolve(${J(app.stand.wallet)});
      return real(name, args);
    };
    const f = window.fetch;
    window.fetch = (u, o) => String(u?.url ?? u).endsWith('/whats-new.json')
      ? Promise.resolve(new Response(${J(J(FEED))}, { status: 200, headers: { 'content-type': 'application/json' } }))
      : f(u, o);
    return true;
  })()`);
}

const go = (app, area, ...path) => app.run(`(__pill.go({ project: null, screen: { kind: "settings-page", area: ${J(area)}${path.length ? `, path: ${J(path)}` : ""} } }), true)`);
/** A section by its name; the release on offer's, named by its version, by its class. */
export const section = (name) => (name.startsWith(".") ? `document.querySelector('.us-page section.us-sec${name}')` : `document.querySelector('.us-page section.us-sec[data-sec-name=${J(name)}]')`);
/** A section drawn, with its action's words where it has one. */
const acts = (name, words) => (words ? `${section(name)}?.querySelector('.us-sec-a')?.textContent.trim() === ${J(words)}` : `!!${section(name)}`);

/** A folder handed to the page's own folder chooser, as the system's would. */
const PICK = `(() => {
  const i = document.querySelector('input[type=file][webkitdirectory]');
  const file = (path, text) => Object.defineProperty(new File([text], path.split('/').pop()), 'webkitRelativePath', { value: path });
  Object.defineProperty(i, 'files', { configurable: true, value: [file('triage/SKILL.md', '---\\nname: Triage\\ndescription: Sorts new reports.\\n---\\n'), file('triage/reference/labels.md', 'bug, idea, question\\n'.repeat(80))] });
  i.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;

/** Each screen: how it is reached, and the section it is about with its action's words. */
export const SCREENS = {
  "skills-top": { section: "Skill", top: true, open: (app) => go(app, "skills", SKILL) },
  "skills-files": { section: "Files", label: "Replace files", open: (app) => go(app, "skills", SKILL) },
  "skills-add-folder": {
    section: "Folder",
    label: "Choose another",
    open: async (app) => {
      await go(app, "skills", "add");
      await app.until(`!!document.querySelector('.us-page') && !!document.querySelector('input[type=file][webkitdirectory]')`, 15_000);
      await app.run(PICK);
    },
  },
  memory: { section: "On your machines", label: "Look again", also: ["Imported", "Upload sessions"], open: (app) => go(app, "memory") },
  "memory-looking": {
    section: "On your machines",
    label: "Looking",
    open: async (app) => {
      await go(app, "memory");
      await app.until(acts("On your machines", "Look again"), 15_000);
      await app.run(`(() => { window.__hold = true; const b = [...${section("On your machines")}.querySelectorAll('.us-sec-a, .us-add')].find((x) => x.getClientRects().length); b.focus({ preventScroll: true }); b.click(); return true; })()`);
    },
    after: (app) => app.run(`(window.__hold = false, window.__held?.(), true)`),
  },
  "updates-offer": {
    section: ".upv",
    label: "Update",
    open: async (app) => {
      await app.run(`__pill.fleet.fixture({ state: "available", nodes: 3 }).then(() => true)`);
      await go(app, "updates");
    },
    after: (app) => app.run(`__pill.fleet.clear().then(() => true)`),
  },
  "whats-new-changes": { section: "Changes", label: "Expand all", open: (app) => go(app, "updates", "whats-new") },
  "skills-installed": { section: "Installed", label: "Add skill", adds: true, open: (app) => go(app, "skills") },
  "integrations-health": { section: "Health", label: "Test connection", open: (app) => go(app, "integrations", "github") },
  "integrations-health-signed-out": { section: "Health", label: "Sign in", open: (app) => go(app, "integrations", "gitlab") },
  "integrations-sign-in": { section: "Sign-in", label: "Test connection", open: (app) => go(app, "integrations", "github", "work") },
  "integrations-sign-in-signed-out": { section: "Sign-in", label: "Sign in", open: (app) => go(app, "integrations", "gitlab", "work") },
  "integrations-wallet": { section: "Wallet", label: "Refresh wallet", open: (app) => go(app, "integrations", "stripe-link", "personal") },
  "vault-access": { section: "Access", label: "Reset to source default", foot: true, open: (app) => go(app, "vault", LOGIN) },
};

/** A screen put up and at rest, its section in view. */
export async function show(app, name) {
  const s = SCREENS[name];
  await s.open(app);
  await app.until(acts(s.section, s.label), 15_000).catch(async (e) => {
    throw new Error(`${name}: ${e.message}: ${await app.run(`location.hash + ' ' + (document.querySelector('.us-page')?.textContent ?? 'no page').slice(0, 600)`)}`);
  });
  await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`);
  await app.run(`(${section(s.section)}.scrollIntoView({ block: ${J(s.top ? "end" : "center")} }), true)`);
  await new Promise((r) => setTimeout(r, 350));
  return s;
}
export const leave = async (app, name) => void (await SCREENS[name].after?.(app));

/** Updates while an update stands stopped and a newer release is on offer: "Update" waits on Resume or Cancel, all three in view.
 *  Put up straight over "updates-offer", never after its `leave`: the hub's own answer, asked for once the stand-in is gone, can land over this one's machines. `leave` it as "updates-offer". */
export async function showStopped(app) {
  await app.run(`__pill.fleet.fixture({ state: "halted", newer: true, nodes: 3 }).then(() => true)`);
  await go(app, "updates");
  await app.until(`${acts(".upv", "Update")} && ${section(".upv")}.querySelector('.us-sec-a').disabled && ${section(".upv")}.querySelector('[data-scope]')?.textContent === 'Hub and 3 machines' && document.querySelectorAll('.us-page .upb > .u-btn').length === 2`, 15_000).catch(async (e) => {
    throw new Error(`updates stopped: ${e.message}: ${await app.run(`(document.querySelector('.us-page')?.textContent ?? 'no page').slice(0, 600)`)}`);
  });
  await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`);
  // From Update to Resume and Cancel, centred: the page moves only where it is taller than its frame.
  await app.run(`(() => {
    const top = ${section(".upv")}.querySelector('.us-sec-a').getBoundingClientRect().top, bottom = document.querySelector('.us-page .upb').getBoundingClientRect().bottom;
    let e = ${section(".upv")};
    while (e && !(e.scrollHeight > e.clientHeight && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement;
    e?.scrollBy(0, (top + bottom) / 2 - innerHeight / 2);
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 350));
}
/** That screen's three buttons as drawn: whether each can be pressed, stands where a pointer meets it, and its look. */
export const STOPPED = `[${section(".upv")}.querySelector('.us-sec-a'), ...document.querySelectorAll('.us-page .upb > .u-btn')].map((b) => {
  const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), c = getComputedStyle(b);
  return { words: b.textContent.trim(), disabled: b.disabled || b.getAttribute('aria-disabled') === 'true', seen: !!hit && b.contains(hit), fill: c.backgroundColor, opacity: c.opacity };
})`;

/** What a section's head, action and foot row are as drawn. Distances are in px, along the reading direction. */
export const probe = (name) => `(() => {
  const s = ${section(name)}, h = s.querySelector(':scope > .us-sec-h'), h2 = h.querySelector(':scope > h2'), note = h.querySelector(':scope > .us-sec-note');
  const b = h.querySelector(':scope > .us-sec-a'), al = b?.querySelector('.us-sec-al'), foot = s.querySelector(':scope > .us-row.us-add');
  const rtl = getComputedStyle(s).direction === 'rtl';
  const box = (e) => { const r = e.getBoundingClientRect(); return r.width || r.height ? r : null; };
  const words = (e) => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); };
  const start = (r) => (rtl ? -r.right : r.left), end = (r) => (rtl ? -r.left : r.right);
  const n = (x) => Math.round(x * 10) / 10;
  const S = box(s), B = b && box(b), F = foot && box(foot), H = words(h2), N = note && box(note);
  // What the head stands over: the first thing under it a person sees.
  const under = [...s.children].find((e) => e !== h && !e.matches('.sr') && box(e));
  const list = under?.matches('.upw-cs') ? under.firstElementChild : under;
  const c = B && getComputedStyle(b), fc = F && getComputedStyle(foot);
  const hit = B && document.elementFromPoint(B.left + B.width / 2, B.top + B.height / 2);
  return {
    action: s.dataset.secAction ?? null,
    head: B && {
      words: b.textContent.trim(), height: n(B.height), width: n(B.width), end: n(end(S) - end(B)), wordsEnd: n(end(S) - end(words(al))),
      middle: n(B.top + B.height / 2 - (H.top + H.height / 2)),
      clear: list ? n(box(list).top - B.bottom) : null,
      gap: list ? n(box(list).top - (B.bottom - parseFloat(c.borderBottomWidth))) : null,
      afterName: n(start(B) - end(N ?? H)),
      fill: c.backgroundColor, ink: c.color, opacity: c.opacity, radius: c.borderTopLeftRadius, clip: c.backgroundClip,
      busy: b.getAttribute('aria-busy'), focused: document.activeElement === b, pressed: !!hit && b.contains(hit), cut: al.scrollWidth > al.clientWidth,
    },
    foot: F && {
      words: foot.textContent.trim(), plus: !!foot.querySelector('.ic'), height: n(F.height),
      painted: n(F.height - (fc.backgroundClip === 'padding-box' ? parseFloat(fc.borderTopWidth) + parseFloat(fc.borderBottomWidth) : 0)),
      over: n(F.top + parseFloat(fc.borderTopWidth) - box(foot.previousElementSibling.getClientRects().length ? foot.previousElementSibling : list).bottom),
      centred: (() => { const w = words(foot.querySelector('.us-row-n')); return n((w.left + w.right) / 2 - (F.left + F.right) / 2); })(),
      radius: fc.borderTopLeftRadius, fill: fc.backgroundColor,
    },
    // From the column's top to the section's, and from its name to the first row's words.
    top: (() => { const col = s.closest('.us-col').getBoundingClientRect(), lead = s.previousElementSibling?.matches('.us-lead') ? box(s.previousElementSibling) : null; return n(S.top - (lead?.bottom ?? col.top)); })(),
    row: (() => { const e = s.querySelector('.us-row-n'); return e && box(e) ? n(words(e).top - H.bottom) : null; })(),
    name: { start: n(start(H) - start(S)), lines: Math.round(H.height / parseFloat(getComputedStyle(h2).lineHeight)), over: h2.scrollWidth > h2.clientWidth },
    // A form under the section: its first label from the panel, and its second from the first field.
    form: (() => {
      const [a, b] = s.nextElementSibling?.matches('.us-form') ? s.nextElementSibling.querySelectorAll('label, .kl') : [];
      const field = s.nextElementSibling?.querySelector?.('input'), c = field && getComputedStyle(field);
      return b ? { gap: n(box(s.nextElementSibling).top - S.bottom), first: n(words(a).top - box(list).bottom), next: n(words(b).top - (box(field).bottom - (c.backgroundClip === 'padding-box' ? parseFloat(c.borderBottomWidth) : 0))) } : null;
    })(),
    note: N && { words: note.textContent.trim(), after: n(start(N) - end(H)) },
    second: (() => { const e = document.createElement('i'); e.style.color = 'var(--u-text-2)'; s.append(e); const v = getComputedStyle(e).color; e.remove(); return v; })(),
    wide: document.documentElement.scrollWidth > innerWidth || h.scrollWidth > h.clientWidth,
  };
})()`;

/** A skill's files as a table (every frame but the phone): its reach, and each row's path, size and chevron. */
export const FILES = `(() => {
  const s = ${section("Files")}, t = s.querySelector('table.skf');
  const words = (e) => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); };
  const n = (x) => Math.round(x * 100) / 100, S = s.getBoundingClientRect(), sizes = t.tHead.rows[0].cells[1];
  // The chevron of the row Name, over the table on the same page: the line every row's chevron stands on.
  const name = [...${section("Skill")}.querySelectorAll('.us-row')].find((r) => r.querySelector('.us-row-n')?.textContent.trim() === 'Name').querySelector('.us-row-e > .ic').getBoundingClientRect();
  const scrolls = [];
  for (let e = t; e; e = e.parentElement) if (e.scrollWidth > e.clientWidth && /auto|scroll/.test(getComputedStyle(e).overflowX)) scrolls.push(String(e.className || e.tagName));
  return {
    scrolls, wide: s.scrollWidth > s.clientWidth, past: n(t.getBoundingClientRect().right - S.right),
    head: n(S.right - words(sizes).right),
    rows: [...t.tBodies[0].rows].map((r) => {
      const [path, size, end] = r.cells, h = path.querySelector('.u-mid-h'), tail = path.querySelector('.u-mid-t'), T = words(tail), Z = words(size), I = end.querySelector('.ic').getBoundingClientRect();
      return {
        path: path.textContent.trim(), size: size.textContent.trim(), sizeEnd: n(S.right - words(size).right), chevron: n(S.right - I.right), offName: n(I.left - name.left), offLevel: n((I.top + I.bottom) / 2 - (T.top + T.bottom) / 2), offSize: n(I.left - Z.right),
        cut: !!h && h.scrollWidth > h.clientWidth, tail: tail.getBoundingClientRect().right <= path.getBoundingClientRect().right + 0.5, apart: n(words(size).left - tail.getBoundingClientRect().right), height: n(r.getBoundingClientRect().height),
      };
    }),
  };
})()`;
