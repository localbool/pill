// The sign-in page before any pairing, in a headless Chrome at the real hub's own address (CHROME, dist and
// target/release/pill-hub): on a device in Chinese it is in Chinese where the hub offers it, by what `/pill.json` says
// alone, and goes on so through a pairing into the app; where the hub does not, it is as it always was, asks for no
// Chinese and keeps nothing.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cmd, openApp, rows } from "./browser.mjs";

const J = JSON.stringify;
const DIST = resolve(fileURLToPath(new URL(".", import.meta.url)), "../dist");
/** The Chinese files the page asked for: a language's words (`zh-CN`), and its integrations' names (`zh-CN-integrations`). */
const chunks = `performance.getEntriesByType('resource').map((e) => /\\/assets\\/i18n-(zh-(?:CN|TW)(?:-integrations)?)-/.exec(e.name)?.[1]).filter(Boolean).sort()`;
const kept = `Object.keys(localStorage).filter((k) => k.startsWith('pill.locale.'))`;
const HEAD = `document.querySelector('.gate h1')?.textContent.trim()`;
const STANDS = `({ lang: document.documentElement.lang, head: ${HEAD}, kept: ${kept}, chunks: ${chunks} })`;
/** A device in these languages, and every language and heading its page was drawn with, frame by frame. */
const device = (languages) => `(() => {
  Object.defineProperty(navigator, 'languages', { get: () => ${J(languages)} });
  Object.defineProperty(navigator, 'language', { get: () => ${J(languages[0])} });
  const w = (window.__drawn = []);
  const look = () => { const h = document.querySelector('.gate h1')?.textContent.trim(); if (h) { const now = document.documentElement.lang + ' ' + h; if (w.at(-1) !== now) w.push(now); } requestAnimationFrame(look); };
  requestAnimationFrame(look);
})()`;

/** The demo's hub, serving the app itself at its own address, as it does for a person. */
async function hubWith(t, features) {
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: features, PILL_HUB_APP: DIST });
  const app = await openApp({ signal: t.signal });
  const address = readFileSync(join(app.hub, "clients.addr"), "utf8").trim();
  /** A device not paired yet, opened at the hub, given to `use`, then closed. */
  const at = async (languages, path, use, size = {}) => {
    const page = await app.page(`http://${address}/${path}`, { ...size, script: device(languages) });
    try {
      return await use(page);
    } finally {
      await page.close();
    }
  };
  return { app, address, at };
}
/** A pairing link of the hub's, its fragment alone. */
const linkOf = (app) => /#k=[^"\\]+/.exec(J(cmd(app.hub, "device.pair_link", { via: "local" })))[0];
const request = (app) => rows(app.hub, "workspace")[0].pairing_requests?.at(-1);

test("a hub that offers it: the sign-in page is in the device's language from its first frame, and nothing is kept", { timeout: 300_000 }, async (t) => {
  const { app, address, at } = await hubWith(t, "i18n_chinese");
  try {
    assert.equal((await (await fetch(`http://${address}/pill.json`)).json()).i18n_chinese, true);
    for (const [languages, lang, head, chunk] of [
      [["zh-CN", "en"], "zh-Hans", "登录", ["zh-CN"]],
      [["zh-HK"], "zh-Hant", "登入", ["zh-TW"]],
      [["en-US", "zh-CN"], "en", "Sign in", []],
      [["fr-FR"], "en", "Sign in", []],
    ])
      for (const size of [{}, { width: 390, height: 844 }])
        await t.test(`${languages} ${size.width ?? "desktop"}`, () =>
          at(languages, "", async (page) => {
            await page.until(`!!${HEAD}`, 20_000);
            await new Promise((r) => setTimeout(r, 400));
            const now = await page.run(STANDS);
            // Its words once; its integrations' names as well once Settings has come ahead, sooner or later than this.
            const words = now.chunks.filter((c) => !chunk.some((own) => c === `${own}-integrations`));
            assert.deepEqual([now.lang, now.head, now.kept, words], [lang, head, [], chunk]);
            assert.deepEqual(await page.run(`__drawn`), [`${lang} ${head}`], "never first in another");
          }, size));
    await t.test("opened from a pairing link: waiting, then approved, in Chinese throughout, and only the welcome is kept", () =>
      at(["zh-CN"], linkOf(app), async (page) => {
        await page.until(`document.querySelector('.gpw')?.dataset.pairing === 'waiting'`, 30_000);
        const now = await page.run(STANDS);
        assert.deepEqual([now.lang, now.kept], ["zh-Hans", []]);
        assert.match(now.head, /^\p{Script=Han}/u);
        const drawn = await page.run(`__drawn`);
        assert.ok(drawn.every((d) => /^zh-Hans \p{Script=Han}/u.test(d)), J(drawn));
        await page.run(`(window.__langs = new Set(), new MutationObserver(() => __langs.add(document.documentElement.lang)).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] }), true)`);
        cmd(app.hub, "device.approve_pairing", { request: request(app).id });
        await page.until(`localStorage.getItem('pill.locale.enabled') === '1' && !!document.querySelector('.col')`, 60_000);
        assert.deepEqual(await page.run(`[document.documentElement.lang, [...__langs].filter((l) => l !== 'zh-Hans')]`), ["zh-Hans", []], "no English between the two");
      }));
    await t.test("a link to another hub, which does not offer it: English there, and this page's own language again once given up", () =>
      at(["zh-TW"], "", async (page) => {
        await page.until(`${HEAD} === '登入'`, 20_000);
        // The other hub: it answers `/pill.json`, and its line never opens.
        await page.run(`(() => { const real = window.fetch; window.fetch = (u, o) => (String(u?.url ?? u).startsWith('http://127.0.0.1:9/') ? Promise.resolve(new Response('{"url":"/"}', { headers: { 'content-type': 'application/json' } })) : real(u, o)); window.WebSocket = class { close() {} send() {} }; return true; })()`);
        const typed = `http://127.0.0.1:9/#k=hpk_0123456789abcdef0123&t=pd_other`;
        await page.run(`(() => { const i = document.querySelector('#si-i'); i.value = ${J(typed)}; i.dispatchEvent(new InputEvent('input', { bubbles: true })); document.querySelector('.gate form').requestSubmit(); return true; })()`);
        await page.until(`!!document.querySelector('.gpw') && document.documentElement.lang === 'en'`, 20_000);
        await page.run(`([...document.querySelectorAll('.gate button')].find((b) => b.textContent.trim() === 'Cancel').click(), true)`);
        await page.until(`${HEAD} === '登入' && document.documentElement.lang === 'zh-Hant'`, 20_000);
        assert.deepEqual(await page.run(kept), []);
      }));
  } finally {
    await app.close();
  }
});

test("a hub that does not: English on a device in Chinese, no Chinese asked for and nothing kept, paired or not", { timeout: 240_000 }, async (t) => {
  const { app, address, at } = await hubWith(t, "-i18n_chinese");
  try {
    const said = await (await fetch(`http://${address}/pill.json`)).json();
    assert.ok(!("i18n_chinese" in said), J(said));
    await at(["zh-CN"], "", async (page) => {
      await page.until(`!!${HEAD}`, 20_000);
      await new Promise((r) => setTimeout(r, 400));
      assert.deepEqual(await page.run(STANDS), { lang: "en", head: "Sign in", kept: [], chunks: [] });
    });
    await at(["zh-CN"], linkOf(app), async (page) => {
      await page.until(`document.querySelector('.gpw')?.dataset.pairing === 'waiting'`, 30_000);
      cmd(app.hub, "device.approve_pairing", { request: request(app).id });
      await page.until(`!!document.querySelector('.col')`, 60_000);
      await new Promise((r) => setTimeout(r, 1000));
      const now = await page.run(STANDS);
      assert.deepEqual([now.lang, now.kept, now.chunks], ["en", [], []]);
      const drawn = await page.run(`__drawn`);
      assert.ok(drawn.every((d) => d.startsWith("en ") && !/\p{Script=Han}/u.test(d)), J(drawn));
    });
  } finally {
    await app.close();
  }
});
