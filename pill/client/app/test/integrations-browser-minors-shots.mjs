// Pictures of Your Browser's follow-up minors and the offer's machine guard (itm_01MAXQMK95RBD1P68YK0AF2D79,
// itm_01MAWTH882ECH4H3YF2MDDHSYE), in the real app against its own hub, for the UI quality gate
// (engineering/ui-quality-gate): desktop 1440x900 (a mouse), tablet 834x1194 and phone 390x844 (a finger), each in Ink
// (dark) and Paper (light), and a sheet for each group and size. Not a test: it says what it could not reach, and exits 1 for it.
//
//   1-health       unpaired-dia: Dia works and no other browser is paired; unpaired-alone: Your Browser on its own
//   2-disconnect   preload: Disconnect while the profiles are on their way; loaded: once they have come; refused: what
//                  Dia's own Disconnect was refused, over what an earlier one left behind; done: Your Browser disconnected,
//                  with what that one left; done-clean: with nothing left behind
//   3-remove       profile: Remove profile on a profile named after its Mac; confirm: its question; removed: its toast
//   4-asks         request: an access request in its thread; suggest: a suggestion connected; inbox: the Inbox's rows;
//                  page: the request's page; signin: a sign-in ask. All of iMessage on a Mac renamed since
//   5-retired      refused: a retired integration's Disconnect, refused
//   6-offer        preload: AWS before the machines have come; none: come, and none connected; ready: one that can keep it
//
//   CHROME=… node test/integrations-browser-minors-shots.mjs <folder>     SHOTS_VIEWS=desktop,tablet,phone SHOTS_ONLY=1,4

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { STUB } from "./integrations-stand-in.mjs";
import { DIALOGS, HELD, J, MAC_OS, browser, connect, conns, dia, go, hold, imessage, letGo, must, nodeCalled, pageOf, press, profs, refusedOnceLeft, see, seedAsks, settings, signIn, sleep, toastsOf, until } from "./integrations-browser-minors-lib.mjs";

const out = resolve(process.argv[2] ?? "integrations-browser-minors-shots");
mkdirSync(join(out, "sheets"), { recursive: true });
const taken = [];
const missed = [];
const asked = (env, of) => !process.env[env] || process.env[env].split(",").includes(of);
const VIEWS = [["desktop", 1440, 900, false], ["tablet", 834, 1194, true], ["phone", 390, 844, true]].filter(([v]) => asked("SHOTS_VIEWS", v));
const MODES = [["ink", "dark"], ["paper", "light"]];
const SEC = (n) => `(document.querySelector('section[data-sec-name="${n}"]')?.innerText ?? '')`;
const PAGE = `(document.querySelector('.us-page')?.innerText ?? '')`;
const DIALOG = `([...document.querySelectorAll('${DIALOGS}')].filter((d) => d.getClientRects().length).at(-1)?.innerText ?? '')`;
const TOASTS = `[...document.querySelectorAll('.u-toast-item:not([data-leaving])')].map((c) => c.innerText).join(' ').replace(/\\s+/g, ' ')`;

async function shot(app, name, tag, ready, middle = "") {
  const file = `${name}-${tag}.png`;
  try {
    await app.until(ready, 15_000);
  } catch {
    missed.push(`${file}: not as asked; it said ${J(await app.run(`(${DIALOG} || document.querySelector('.main')?.innerText || '').slice(0, 500)`))}`);
  }
  if (middle) await see(app, middle);
  await sleep(700);
  if (await app.run(`document.scrollingElement.scrollWidth > innerWidth`)) missed.push(`${file}: runs sideways`);
  await app.shot(join(out, file));
  taken.push(file);
}

/** One workspace a group is seeded in, drawn in both modes at every view. */
async function scene(group, { also = "", seed = () => {}, draw }) {
  if (!asked("SHOTS_ONLY", group)) return;
  for (const [view, width, height, finger] of VIEWS) {
    let app;
    try {
      app = await openApp({ width, height, hover: !finger, plugins: true, studioOs: MAC_OS, ...(also ? { alsoNode: also } : {}) });
      if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const studio = await until(() => nodeCalled(app.hub, "Studio server"));
      const second = also ? await until(() => nodeCalled(app.hub, also.split("|")[0])) : undefined;
      const seeded = await seed(app, studio, second);
      await app.send("Page.addScriptToEvaluateOnNewDocument", { source: HELD });
      await app.send("Page.addScriptToEvaluateOnNewDocument", { source: STUB({ here: studio.id, poll: { kind: "pair_status", helper_installed: true, daemon_running: true, browsers: [], detected_browsers: ["chrome", "dia"] } }) });
      for (const [mode, word] of MODES) {
        const load = async ({ held = "", stay = false } = {}) => {
          if (held) await hold(app, held);
          await app.run(`(sessionStorage.setItem("__toastsStay", ${J(stay ? "1" : "")}), true)`);
          await app.send("Page.navigate", { url: "about:blank" });
          await sleep(300);
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
          await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
          await sleep(400);
        };
        const tag = `${view}-${word}`;
        await draw({ app, tag, studio, second, seeded, load }).catch((e) => missed.push(`${group} ${tag}: ${String(e.message ?? e).slice(0, 400)}`));
      }
    } catch (e) {
      missed.push(`${group} ${view}: ${String(e.message ?? e).slice(0, 400)}`);
    } finally {
      await app?.close();
    }
  }
}

await scene("1", {
  seed: ({ hub }, studio) => connect(hub, "your-browser", studio),
  draw: async ({ app, tag, studio, load }) => {
    if (conns(app.hub, "dia").length) must(app.hub, "integration.disconnect", { connection: conns(app.hub, "dia")[0].id });
    await load();
    await pageOf(app, "Your Browser", "your-browser");
    await shot(app, "1-health-unpaired-alone", tag, `/Not paired/.test(${SEC("Health")}) && !/Affects/.test(${SEC("Health")})`);
    connect(app.hub, "dia", studio);
    dia(app.hub, studio);
    signIn(app.hub);
    await shot(app, "1-health-unpaired-dia", tag, `/Status\\s+Not paired\\s+Disconnected/.test(${SEC("Health")}) && /Affects\\s+Other browsers/.test(${SEC("Health")}) && /Dia/.test(${SEC("Profiles")})`);
  },
});

await scene("2", {
  draw: async ({ app, tag, studio, load }) => {
    const { hub } = app;
    const both = () => {
      connect(hub, "your-browser", studio);
      browser(hub, studio, "Chrome", "chrome-shot");
      connect(hub, "dia", studio);
      dia(hub, studio);
      signIn(hub);
    };
    both();
    const END = ".us-page .us-danger";
    const off = `document.querySelector('${END} button')?.disabled`;
    await load({ held: "integration_profile", stay: true });
    await pageOf(app, "Your Browser", "your-browser");
    await shot(app, "2-disconnect-preload", tag, `${off} === true && !/Dia/.test(${SEC("Profiles")})`, END);
    await letGo(app);
    await shot(app, "2-disconnect-loaded", tag, `${off} === false && /Chrome/.test(${SEC("Profiles")})`, END);
    await app.run(`(globalThis.__wbFail = { "integration.profile_secret_clear": "Studio server is not connected" }, globalThis.__wbRefuse["integration.disconnect"] = { connection: ${J(conns(hub, "dia")[0].id)} }, true)`);
    await refusedOnceLeft(app, /^Disconnect Your Browser$/, /^Disconnect$/, "integration.disconnect");
    if (!(await until(async () => (await toastsOf(app)).includes("Dia is still connected.")))) throw new Error(`no toast: ${await toastsOf(app)}`);
    await app.run(`(globalThis.__wbFail = {}, globalThis.__wbRefuse = {}, true)`);
    await pageOf(app, "Dia", "dia", "dia");
    await refusedOnceLeft(app, /^Remove profile$/, /^Disconnect$/, "integration.disconnect", "Studio server is not connected");
    await app.until(`/Dia did not disconnect\\. Studio server is not connected\\./.test(${TOASTS})`, 10_000);
    await app.run(`(globalThis.__wbFail = {}, true)`);
    await pageOf(app, "Your Browser", "your-browser");
    await shot(app, "2-disconnect-refused", tag, `/Dia did not disconnect\\./.test(${TOASTS})`);
    await press(app, ".us-page", /^Disconnect Your Browser$/);
    await press(app, DIALOGS, /^Disconnect$/);
    await shot(app, "2-disconnect-done", tag, `/^Your Browser disconnected Chrome's sign-in is still on Studio server, which is not connected\\.$/.test(${TOASTS}.trim())`);
    both();
    await load({ stay: true });
    await pageOf(app, "Your Browser", "your-browser");
    await press(app, ".us-page", /^Disconnect Your Browser$/);
    await press(app, DIALOGS, /^Disconnect$/);
    await shot(app, "2-disconnect-done-clean", tag, `/^Your Browser disconnected$/.test(${TOASTS}.trim())`);
  },
});

await scene("3", {
  also: `Second Mac|${MAC_OS}`,
  seed: ({ hub }, studio) => {
    connect(hub, "imessage", studio);
    imessage(hub, studio, "mac-1");
    must(hub, "node.rename", { node: studio.id, name: "Editing Mac" });
  },
  draw: async ({ app, tag, second, load }) => {
    if (profs(app.hub, "imessage").length < 2) imessage(app.hub, second, "mac-2");
    signIn(app.hub);
    await load();
    await pageOf(app, "Editing Mac", "imessage", "mac-1");
    await shot(app, "3-remove-profile", tag, `document.querySelector('.us-page .us-danger button')?.textContent.trim() === 'Remove profile'`, ".us-page .us-danger");
    await pageOf(app, "Second Mac", "imessage", "mac-2");
    await press(app, ".us-page", /^Remove profile$/);
    await shot(app, "3-remove-confirm", tag, `/Remove the Second Mac profile\\?/.test(${DIALOG})`);
    await press(app, DIALOGS, /^Remove$/);
    await shot(app, "3-remove-removed", tag, `/Second Mac profile removed/.test(${TOASTS}) && !${DIALOG}`);
  },
});

await scene("4", {
  seed: (app, studio) => seedAsks(app, studio),
  draw: async ({ app, tag, seeded, load }) => {
    const { im, gh, ask, project } = seeded;
    await load();
    const CARD = `document.querySelector('details[data-kind="ask"][data-id="${im.request}"]')`;
    const SUGGEST = `document.querySelector('details[data-kind="integration_suggest"]')`;
    await go(app, { kind: "thread", id: im.thread }, project);
    await app.until(`!!${CARD} && ${SUGGEST}?.dataset.state === 'connected'`, 20_000);
    await app.run(`(${SUGGEST}.open || ${SUGGEST}.querySelector('summary').click(), true)`);
    await shot(app, "4-asks-suggest", tag, `${SUGGEST}.querySelector('.um-int-made .ue-kid-n')?.innerText === 'iMessage on Editing Mac' && !/Studio server/.test(${SUGGEST}.innerText)`, 'details[data-kind="integration_suggest"]');
    await shot(app, "4-asks-request", tag, `/use iMessage's Editing Mac profile/.test(${CARD}.innerText) && !/Studio server/.test(${CARD}.innerText)`, `details[data-id="${im.request}"]`);
    await go(app, { kind: "needs" }, project);
    const ROW = (id) => `(document.querySelector('li[data-request-id="${id}"]')?.innerText ?? '')`;
    await shot(app, "4-asks-inbox", tag, `/use iMessage's Editing Mac profile/.test(${ROW(im.request)}) && /use GitHub's Northfield profile/.test(${ROW(gh.request)})`);
    await go(app, { kind: "needs", ask: im.request }, project);
    await shot(app, "4-asks-page", tag, `/Profile\\s+Editing Mac\\s+Level/.test(document.querySelector('.um-int-rqp')?.innerText ?? '')`);
    await go(app, { kind: "needs", ask }, project);
    await shot(app, "4-asks-signin", tag, `/Editing Mac[^]*iMessage on Editing Mac/.test(document.querySelector('.cnp-kv')?.innerText ?? '')`);
  },
});

await scene("5", {
  seed: ({ hub }, studio) => {
    connect(hub, "docusign", studio);
    must(hub, "integration.profile_add", { integration_id: "docusign", name: "Legal", capability_tier: "standard" });
    signIn(hub);
  },
  draw: async ({ app, tag, load }) => {
    await load();
    await settings(app);
    await app.run(`(globalThis.__wbFail["integration.disconnect"] = "Studio server is not connected", true)`);
    await press(app, ".us-page", /^Disconnect Docusign$/);
    await press(app, DIALOGS, /^Disconnect$/);
    await shot(app, "5-retired-refused", tag, `[...document.querySelectorAll('.u-confirm [role=alert]')].some((x) => x.innerText.trim() === 'Studio server is not connected.')`);
  },
});

await scene("6", {
  draw: async ({ app, tag, load }) => {
    const READY = `!!document.querySelector('.us-page .um-int-connect')`;
    const drawn = `/Tool/.test(${SEC("What runs")})`;
    await load({ held: "node" });
    await pageOf(app, "AWS", "aws");
    await shot(app, "6-offer-preload", tag, `${drawn} && !document.querySelector('.um-int-stuck') && !/Add a machine/.test(${PAGE})`);
    await letGo(app);
    await shot(app, "6-offer-ready", tag, `${drawn} && ${READY}`);
    if ((await app.run("globalThis.__stuckSaid")).length) missed.push(`6-offer-ready-${tag}: said none is connected on the way`);
  },
});
await scene("6", {
  // The only machine connected taken away; the Home server, which is not connected, stays.
  seed: ({ hub }, studio) => void must(hub, "node.revoke", { node: studio.id }),
  draw: async ({ app, tag, load }) => {
    await load();
    await pageOf(app, "AWS", "aws");
    await shot(app, "6-offer-none", tag, `/AWS needs .+ that is connected\\. None is\\./.test(${PAGE}) && /Add a machine/.test(${PAGE})`);
  },
});

/** A sheet for each group and size, every state in Dark and Light side by side, drawn by a Chrome of its own. */
async function sheets() {
  const groups = new Map();
  for (const f of taken) {
    const [, n, group, state, view, word] = /^(\d)-([a-z]+)-(.+)-(desktop|tablet|phone)-(dark|light)\.png$/.exec(f);
    const key = `${n}-${group}-${view}`;
    if (!groups.has(key)) groups.set(key, { view, states: new Map() });
    const at = groups.get(key).states;
    at.set(state, { ...at.get(state), [word]: f });
  }
  const app = await openApp({ width: 1600, height: 1000, bare: true, scale: 1 });
  try {
    const { targetId } = await app.cdp("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await app.cdp("Target.attachToTarget", { targetId, flatten: true });
    await app.cdp("Page.enable", {}, sessionId);
    for (const [key, { view, states }] of groups) {
      const col = { desktop: 960, tablet: 560, phone: 390 }[view];
      const across = { desktop: 1, tablet: 1, phone: 2 }[view];
      const width = 48 + across * (2 * col + 12) + (across - 1) * 28;
      const img = (f) => (f ? `<img src="data:image/png;base64,${readFileSync(join(out, f)).toString("base64")}" style="width:${col}px;display:block">` : `<div style="width:${col}px;height:200px;color:#f88">missing</div>`);
      const cells = [...states].map(([state, v]) => `<figure style="margin:0;display:grid;gap:8px"><figcaption style="font:600 16px system-ui;color:#ddd">${state}</figcaption><div style="display:flex;gap:12px;align-items:start">${img(v.dark)}${img(v.light)}</div></figure>`);
      const html = `<!doctype html><body style="margin:0;padding:24px;background:#26272a"><h1 style="font:700 20px system-ui;color:#fff;margin:0 0 20px">${key}</h1><div style="display:grid;grid-template-columns:repeat(${across},max-content);gap:28px">${cells.join("")}</div></body>`;
      const { frameTree } = await app.cdp("Page.getFrameTree", {}, sessionId);
      await app.cdp("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
      await app.cdp("Page.setDocumentContent", { frameId: frameTree.frame.id, html }, sessionId);
      await sleep(900);
      const { cssContentSize } = await app.cdp("Page.getLayoutMetrics", {}, sessionId);
      const pic = await app.cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.ceil(cssContentSize.height), scale: 1 } }, sessionId);
      writeFileSync(join(out, "sheets", `${key}.png`), Buffer.from(pic.data, "base64"));
    }
    console.log(`sheets: ${groups.size}`);
  } finally {
    await app.close();
  }
}
await sheets().catch((e) => missed.push(`sheets: ${String(e.message ?? e).slice(0, 300)}`));

writeFileSync(join(out, "notes.json"), J({ taken, missed }, null, 2));
console.log(`shots: ${taken.length} taken, ${missed.length} not as asked`);
for (const m of missed) console.log(`  ${m}`);
process.exitCode = missed.length ? 1 : 0;
