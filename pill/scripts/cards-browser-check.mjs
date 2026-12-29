// The hub's cards through real pill.link relays in real Chromium, WebKit and
// Firefox (scripts/cards-browser-check.sh runs it): starts the cards_browser_hub
// example (its path is the first argument) and, for each browser, on a relay
// serving cards on its own origin and on one with a separate cards origin,
// opens a public and a password-guarded card of each kind. Checks the card
// CSP's `connect-src` (the card's own URL, `data:`, `blob:`), the unlock
// cookie's path (`context.cookies()`), `?t=` capability links, `data:`/`blob:`
// fetches, `window.pillCard.action(…)` reaching the hub, and that nothing
// fails: no console error, no failed request (`requestfailed`), no CSP
// violation. Then that a card's scripts cannot `fetch` another card's URL,
// and that another site's page without the card page's key posts no action
// to a public card. And a page made with Pill's card kit (`kit: 1`): its parts
// drawn, in the kit's colours Dark and Light, and working, on a phone's width.
// With CARDS_SHOTS=<folder>, pictures of that page go there.
// Prints a PASS/FAIL matrix; exits 1 on any failure.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { createInterface } from "node:readline";
import { chromium, firefox, webkit } from "playwright";

const binary = process.argv[2];
if (!binary) {
  console.error("usage: node cards-browser-check.mjs <cards_browser_hub binary>");
  process.exit(2);
}

// With CARDS_TLS_CERT and CARDS_TLS_KEY (a self-signed pair for localhost),
// a TLS proxy in front of a third relay: the cards' unlock cookie is Secure,
// and WebKit keeps a Secure cookie only over https. Each request is passed
// on as it came (method, path, headers, body) to the relay at `tls_backend`.
let backend = null;
let tlsOrigin = null;
let proxy = null;
if (process.env.CARDS_TLS_CERT && process.env.CARDS_TLS_KEY) {
  proxy = https.createServer({ cert: readFileSync(process.env.CARDS_TLS_CERT), key: readFileSync(process.env.CARDS_TLS_KEY) }, (req, res) => {
    if (!backend) {
      res.writeHead(503).end();
      return;
    }
    const [host, port] = [backend.slice(0, backend.lastIndexOf(":")), Number(backend.slice(backend.lastIndexOf(":") + 1))];
    const out = http.request({ host, port, method: req.method, path: req.url, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.rawHeaders);
      answer.pipe(res);
    });
    out.on("error", () => res.destroy());
    req.pipe(out);
  });
  await new Promise((done) => proxy.listen(0, "127.0.0.1", done));
  tlsOrigin = `https://localhost:${proxy.address().port}`;
}

const hub = spawn(binary, [], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, ...(tlsOrigin ? { PILL_CARDS_TLS_ORIGIN: tlsOrigin } : {}) } });
// However this ends (a failed check that throws, a timeout, Ctrl-C, or the
// end), the hub is stopped, and on its SIGINT it removes its scratch
// directory: never a hub left running.
process.on("exit", () => {
  if (hub.exitCode === null && hub.signalCode === null) hub.kill("SIGINT");
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));
const actions = [];
const ready = new Promise((resolve, reject) => {
  const lines = createInterface({ input: hub.stdout });
  lines.on("line", (line) => {
    if (line.startsWith("ready ")) resolve(JSON.parse(line.slice(6)));
    else if (line.startsWith("action ")) {
      const [, token, ...rest] = line.split(" ");
      actions.push({ token, payload: JSON.parse(rest.join(" ")) });
    }
  });
  hub.on("exit", (code) => reject(new Error(`cards_browser_hub exited (${code}) before it was ready`)));
  setTimeout(() => reject(new Error("cards_browser_hub was not ready in 60 s")), 60_000);
});
const setup = await ready;
backend = setup.tls_backend ?? null;
if (tlsOrigin && !backend) throw new Error("cards_browser_hub started no relay behind the TLS proxy");
const { hub_id: hubId, password, cards } = setup;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const redact = (text) => String(text).replaceAll(hubId, "<hub>").replace(/\/c\/<hub>\/[A-Za-z0-9_-]+/g, "/c/<hub>/<card>").replace(/([?&]t=)[^&"'\s]+/g, "$1<cap>");

/** The CSP a card served at `origin` carries. */
const cspFor = (origin, token) =>
  `sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob:; connect-src ${origin}/c/${hubId}/${token}/ data: blob:; form-action ${origin}/c/${hubId}/${token} ${origin}/c/${hubId}/${token}/; frame-ancestors 'self' https://app.pill.link; base-uri 'none'`;

async function waitForAction(token, choice) {
  for (let i = 0; i < 50; i++) {
    if (actions.some((a) => a.token === token && a.payload.choice === choice)) return true;
    await sleep(100);
  }
  return false;
}

const results = [];

// Another site: an empty page on an origin of its own.
const elsewhere = http.createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Elsewhere</title><p>elsewhere</p>"));
await new Promise((done) => elsewhere.listen(0, "127.0.0.1", done));
const elsewhereOrigin = `http://127.0.0.1:${elsewhere.address().port}`;

/** One scenario in a fresh context (`as`: what device it is on): `run(page, context, record)` throws on a failed check. */
async function scenario(browser, browserName, config, name, run, as = {}) {
  const record = { browser: browserName, config, card: name, checks: [], errors: [], warnings: [], failed: [], violations: [] };
  results.push(record);
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...as });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.__violations = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  page.on("console", (m) => {
    if (m.type() === "error") record.errors.push(redact(m.text()));
    else if (m.type() === "warning") record.warnings.push(redact(m.text()));
  });
  page.on("pageerror", (e) => record.errors.push(redact(`pageerror: ${e.message}`)));
  page.on("requestfailed", (r) => record.failed.push(redact(`${r.method()} ${r.url()} ${r.failure()?.errorText}`)));
  record.navigations = [];
  page.on("request", (r) => { if (r.isNavigationRequest()) record.navigations.push(redact(`${r.method()} ${r.url()}`)); });
  const check = (ok, what) => {
    record.checks.push(`${ok ? "ok" : "FAIL"} ${what}`);
    if (!ok) throw new Error(what);
  };
  try {
    await run(page, context, check, record);
    await sleep(500); // Anything that fails late (a body cut off) still counts.
    record.violations.push(...(await page.evaluate(() => window.__violations).catch(() => [])).map(redact));
    check(record.errors.length === 0, `no console errors (${record.errors.length})`);
    check(record.failed.length === 0, `no failed requests (${record.failed.length})`);
    check(record.violations.length === 0, `no CSP violations (${record.violations.length})`);
  } catch (e) {
    record.failure = redact(e.message);
  }
  await context.close();
  return record;
}

/** Opens `url`, checks its CSP and nosniff, and answers the response. */
async function open(page, check, url, origin, token) {
  const response = await page.goto(url, { waitUntil: "load" });
  check(response.status() === 200, `GET page 200 (${response.status()})`);
  const headers = await response.allHeaders();
  check(headers["content-security-policy"] === cspFor(origin, token), `CSP connect-src is the card's own URL: ${redact(headers["content-security-policy"])}`);
  check(headers["x-content-type-options"] === "nosniff", "nosniff");
  return response;
}

async function unlock(page, context, check, origin, token) {
  check((await page.locator("input[name=password]").count()) === 1, "unlock form shown");
  check((await page.locator('meta[property="og:title"]').getAttribute("content")) === "Shared via Pill", "locked og:title");
  await page.locator("input[name=password]").fill(password);
  const [answer, opened] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/unlock") && r.request().method() === "POST"),
    page.waitForResponse((r) => r.request().method() === "GET" && r.request().isNavigationRequest() && new URL(r.url()).pathname === `/c/${hubId}/${token}/`),
    page.locator("form").evaluate((f) => f.requestSubmit()),
  ]);
  await page.waitForLoadState("load");
  check(answer.status() === 303, `POST unlock 303 (${answer.status()})`);
  check(opened.status() === 200, `GET unlocked page 200 (${opened.status()})`);
  check((await opened.allHeaders())["content-security-policy"] === cspFor(origin, token), "unlocked page CSP connect-src is the card's own URL");
  const host = new URL(origin).hostname;
  const path = `/c/${hubId}/${token}`;
  // Every cookie the context holds, unfiltered: `cookies(urls)` leaves out
  // a cookie whose path is not a prefix of the URL's, and a Secure one on
  // a plain-http host it does not take for local.
  const all = await context.cookies();
  const shown = redact(JSON.stringify(all.map((c) => ({ domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite }))));
  const said = redact((await answer.headerValue("set-cookie").catch(() => null)) ?? "(not exposed)").replace(/^([^=;]+)=[^;]*/, "$1=<value>");
  // Host-only (no `Domain=`: never a leading dot), Secure, HttpOnly,
  // SameSite=Lax, on the card's path alone.
  check(all.some((c) => c.path === path && c.domain === host && c.secure && c.httpOnly && c.sameSite === "Lax"), `unlock cookie kept, host-only, Secure, HttpOnly, SameSite=Lax, scoped to the card's path: ${shown}; Set-Cookie: ${said}`);
  check(all.every((c) => c.path === path), `no cookie outside the card's path: ${shown}`);
  const unlocked = await page.waitForFunction(() => document.readyState === "complete" && !document.querySelector("input[name=password]"), null, { timeout: 15_000 }).then(() => true, () => false);
  check(unlocked, "unlocked: no form any more");
}

async function probe(page, check, token, choice, guarded) {
  check((await page.evaluate(() => window.origin)) === "null", "opaque origin (sandboxed)");
  // The page's own script (`assets/app.js`, at the end of its body) has run:
  // a navigation's `load` can be the page before it.
  const ran = await page.waitForFunction(() => document.readyState === "complete" && typeof window.__probe === "function", null, { timeout: 15_000 }).then(() => true, () => false);
  check(ran, "the card's own script asset ran");
  const out = await page.evaluate((c) => window.__probe(c), choice);
  check(out.style === "rgb(1, 2, 3)", `stylesheet asset applied (${out.style})`);
  check(out.logo === 8, `picture asset loaded (${out.logo})`);
  check(!guarded || /\/assets\/logo\.svg\?t=/.test(out.logoSrc), `guarded asset links carry ?t= (${redact(out.logoSrc)})`);
  check(out.data === "from-data", `fetch data: (${out.data})`);
  check(out.blob === "from-blob", `fetch blob: (${out.blob})`);
  check(out.asset === "opaque", `fetch own assets/ no-cors (${out.asset})`);
  check(out.action === "opaque:0", `pillCard.action resolves (${out.action})`);
  check(await waitForAction(token, choice), "the action reached the hub");
}

for (const [browserName, type] of [["chromium", chromium], ["webkit", webkit], ["firefox", firefox]]) {
  const browser = await type.launch();
  const version = browser.version();
  for (const [config, origin] of Object.entries(setup.origins)) {
    const url = (token) => `${origin}/c/${hubId}/${token}/`;
    const tag = `${browserName}-${config}`;

    await scenario(browser, browserName, config, "public structured", async (page, _context, check) => {
      await open(page, check, url(cards.public_structured), origin, cards.public_structured);
      check((await page.content()).includes("Body weight"), "the card shows");
    });

    await scenario(browser, browserName, config, "public interactive", async (page, _context, check) => {
      await open(page, check, url(cards.public_interactive), origin, cards.public_interactive);
      await probe(page, check, cards.public_interactive, `public-${tag}`, false);
    });

    await scenario(browser, browserName, config, "public page with the card kit", async (page, _context, check) => {
      await page.setViewportSize({ width: 390, height: 844 });
      for (const [scheme, ink, ground, blue] of [["dark", "rgb(244, 244, 241)", "rgb(29, 30, 27)", "rgb(51, 136, 251)"], ["light", "rgb(18, 19, 17)", "rgb(231, 231, 226)", "rgb(31, 85, 222)"]]) {
        await page.emulateMedia({ colorScheme: scheme });
        // Opened once: Light is the phone's own change of scheme on the open page (and a second visit may be a 304).
        if (scheme === "dark") await open(page, check, url(cards.public_kit), origin, cards.public_kit);
        // A figure says its new value a frame after the page sets it, and colours may ease: both are waited for, then read.
        await page.waitForFunction((ink) => document.querySelector("pill-figure")?.getAttribute("aria-label") === "AED 491,638" && getComputedStyle(document.body).color === ink, ink, { timeout: 5_000 }).catch(() => {});
        const got = await page.evaluate(() => {
          const of = (sel, prop) => getComputedStyle(document.querySelector(sel))[prop];
          return { name: [...document.querySelectorAll("h1")].map((e) => e.textContent).join(), mode: document.compatMode, zoom: document.querySelector("meta[name=viewport]").content, ink: of("body", "color"), ground: of("html", "backgroundColor"), edges: [...document.querySelectorAll("pill-chart .edge")].map((e) => getComputedStyle(e).stroke), drawn: [...document.querySelectorAll("pill-chart path")].every((e) => (e.getAttribute("d") ?? "").length > 20), figure: document.querySelector("pill-figure").getAttribute("aria-label"), rolls: !!document.querySelector("number-flow").shadowRoot, tabs: document.querySelectorAll("pill-tabs [role=radio]").length, wide: document.documentElement.scrollWidth, at: innerWidth };
        });
        check(got.ink === ink && got.ground === ground, `${scheme}: the kit's text and ground (${got.ink}, ${got.ground})`);
        check(got.edges.length === 2 && got.edges[1] === blue && got.drawn, `${scheme}: the chart is drawn in its hues (${got.edges})`);
        check(got.rolls && got.tabs === 3 && got.figure === "AED 491,638", `${scheme}: a figure and tabs (${got.figure}, ${got.tabs})`);
        check(got.name === "Savings plan" && got.mode === "CSS1Compat" && !/maximum-scale|user-scalable/.test(got.zoom), `${scheme}: its name first, drawn by the standards, free to be zoomed (${got.name}, ${got.mode}, ${got.zoom})`);
        check(got.at === 390 && got.wide <= 390, `${scheme}: as wide as the phone (${got.wide} of ${got.at})`);
      }
      // On a computer it is a card, 480px wide, on a ground of its own.
      await page.setViewportSize({ width: 1280, height: 900 });
      for (const [scheme, ground, card] of [["dark", "rgb(18, 19, 17)", "rgb(29, 30, 27)"], ["light", "rgb(244, 244, 241)", "rgb(231, 231, 226)"]]) {
        await page.emulateMedia({ colorScheme: scheme });
        await sleep(300);
        const got = await page.evaluate(() => { const of = (sel) => getComputedStyle(document.querySelector(sel)); const b = document.body.getBoundingClientRect(); return { ground: of("html").backgroundColor, card: of("body").backgroundColor, round: of("body").borderTopLeftRadius, wide: b.width, mid: b.left + b.width / 2 }; });
        check(got.ground === ground && got.card === card && got.round === "16px" && got.wide === 480 && Math.abs(got.mid - 640) <= 10, `${scheme}: a card on a ground at 1280px (${JSON.stringify(got)})`);
        if (process.env.CARDS_SHOTS && config === "cards-origin") await page.screenshot({ path: `${process.env.CARDS_SHOTS}/${browserName}-1280-${scheme}.png` });
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator("pill-tabs button").first().click();
      check((await page.waitForFunction(() => document.querySelector("pill-figure").getAttribute("aria-label") === "AED 209,310", null, { timeout: 5_000 }).then(() => "", () => page.locator("pill-figure").getAttribute("aria-label"))) === "", "a tab pressed draws it again");
      await page.keyboard.press("ArrowRight");
      check((await page.locator("pill-tabs").getAttribute("value")) === "1", "and an arrow moves along them");
      const choice = `kit-${tag}`;
      await page.evaluate((c) => { window.__choice = c; }, choice);
      await page.locator("#go").click();
      check(await waitForAction(cards.public_kit, choice), "its action reached the hub");
    });

    // The same page on a phone, by a finger: a finger's sizes, and pictures of what a phone gets. Playwright's Firefox is no phone.
    if (browserName !== "firefox") await scenario(browser, browserName, config, "public page with the card kit, by a finger", async (page, _context, check) => {
      for (const scheme of ["dark", "light"]) {
        await page.emulateMedia({ colorScheme: scheme });
        if (scheme === "dark") await open(page, check, url(cards.public_kit), origin, cards.public_kit);
        await page.waitForFunction(() => document.querySelector("pill-figure")?.getAttribute("aria-label") === "AED 491,638", null, { timeout: 5_000 }).catch(() => {});
        await sleep(600);
        const got = await page.evaluate(() => ({ finger: matchMedia("(pointer: coarse)").matches, tabs: document.querySelector("pill-tabs").getBoundingClientRect().height, button: document.querySelector("#go").getBoundingClientRect().height, wide: document.documentElement.scrollWidth, at: innerWidth }));
        check(got.finger && got.tabs === 44 && got.button >= 44, `${scheme}: a finger's sizes (${JSON.stringify(got)})`);
        check(got.at === 390 && got.wide <= 390, `${scheme}: as wide as the phone (${got.wide} of ${got.at})`);
        if (process.env.CARDS_SHOTS && config === "cards-origin") await page.screenshot({ path: `${process.env.CARDS_SHOTS}/${browserName}-touch-${scheme}.png` });
      }
      await page.locator("pill-tabs button").first().tap();
      check(await page.waitForFunction(() => document.querySelector("pill-figure").getAttribute("aria-label") === "AED 209,310", null, { timeout: 5_000 }).then(() => true, () => false), "a tab tapped draws it again");
    }, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

    // The unlock cookie is Secure. Over plain http Chromium keeps it (for a
    // host it takes for local); WebKit keeps none, and Firefox's rules for
    // local hosts vary by version. Where there is an https origin (the TLS
    // proxy), guarded cards are checked over plain http for Chromium alone,
    // and over https for every browser.
    const guardedHere = browserName === "chromium" || !origin.startsWith("http:") || !setup.origins["https-origin"];
    if (!guardedHere) {
      results.push({ browser: browserName, config, card: "guarded (both kinds)", skipped: `${browserName} keeps no Secure cookie over plain http: checked on https-origin`, checks: [], errors: [], warnings: [], failed: [], violations: [] });
    }
    if (guardedHere) await scenario(browser, browserName, config, "guarded interactive", async (page, context, check) => {
      await open(page, check, url(cards.guarded_interactive), origin, cards.guarded_interactive);
      await unlock(page, context, check, origin, cards.guarded_interactive);
      await probe(page, check, cards.guarded_interactive, `guarded-${tag}`, true);
    });

    if (guardedHere) await scenario(browser, browserName, config, "guarded structured", async (page, context, check) => {
      await open(page, check, url(cards.guarded_structured), origin, cards.guarded_structured);
      await unlock(page, context, check, origin, cards.guarded_structured);
      check((await page.content()).includes("Guarded weight"), "the card shows once unlocked");
    });

    // The negative: a card's scripts cannot fetch another card. Its CSP
    // violation is the point, so errors here are expected and checked.
    const negative = await scenario(browser, browserName, config, "cross-card fetch refused", async (page, _context, check, record) => {
      await open(page, check, url(cards.public_interactive), origin, cards.public_interactive);
      const other = `${origin}/c/${hubId}/${cards.guarded_interactive}/action`;
      const verdict = await page.evaluate(async (to) => {
        try {
          await fetch(to, { method: "POST", mode: "no-cors", headers: { "Content-Type": "text/plain;charset=UTF-8" }, body: "{}" });
          return "resolved";
        } catch (e) {
          return `rejected: ${e}`;
        }
      }, other);
      check(verdict.startsWith("rejected"), `fetch to another card refused (${verdict})`);
      await sleep(300);
      const violations = await page.evaluate(() => window.__violations);
      check(violations.some((v) => v.startsWith("connect-src")), `a connect-src violation (${redact(violations.join(", "))})`);
      // Expected: clear them, leaving only anything else.
      record.errors = record.errors.filter((e) => !/Content[- ]Security[- ]Policy|connect-src|access control checks|Load failed|Failed to fetch|NetworkError/i.test(e));
      record.failed = record.failed.filter((f) => !f.includes(`/c/<hub>/<card>/action`));
      await page.evaluate(() => { window.__violations = []; });
    });
    void negative;

    // Another site's page, without the key in the card's page, posts what a
    // browser lets it send with no preflight, then JSON with one: none of it
    // reaches the card's thread. (One given the key would be taken.)
    await scenario(browser, browserName, config, "another site's action without the key refused", async (page, _context, check, record) => {
      await page.goto(`${elsewhereOrigin}/`, { waitUntil: "load" });
      const to = `${url(cards.public_interactive)}action`;
      const choice = `evil-${tag}`;
      const statuses = [];
      page.on("response", (r) => { if (r.request().method() === "POST" && r.url() === to) statuses.push(r.status()); });
      const json = await page.evaluate(async ([to, choice]) => {
        const body = JSON.stringify({ action: "choose", choice });
        const post = (more) => fetch(to, { method: "POST", mode: "no-cors", body, ...more });
        await post({ headers: { "Content-Type": "text/plain;charset=UTF-8" } });
        await post({ headers: { "Content-Type": "text/plain" }, referrerPolicy: "no-referrer" });
        await post({ headers: { "Content-Type": "application/x-www-form-urlencoded" } });
        // From an opaque origin, as the card's own page is.
        const frame = document.createElement("iframe");
        frame.setAttribute("sandbox", "allow-scripts");
        const sent = new Promise((done) => window.addEventListener("message", done, { once: true }));
        frame.srcdoc = `<script>fetch(${JSON.stringify(to)},{method:"POST",mode:"no-cors",body:${JSON.stringify(body)}}).finally(()=>parent.postMessage("sent","*"))<\/script>`;
        document.body.append(frame);
        await sent;
        return fetch(to, { method: "POST", headers: { "Content-Type": "application/json" }, body }).then((r) => `answered ${r.status}`, () => "refused");
      }, [to, choice]);
      await sleep(500);
      check(JSON.stringify([...statuses].sort()) === "[403,403,403,415]", `every simple post refused (${statuses})`);
      check(json === "refused", `JSON refused at its preflight (${json})`);
      check(!actions.some((a) => a.payload.choice === choice), "none reached the hub");
      // Expected: a browser says the refused ones.
      record.errors = [];
      record.failed = [];
    });

    if (config === "cards-origin") {
      await scenario(browser, browserName, config, "relay origin redirects to cards origin", async (page, _context, check) => {
        const response = await page.goto(`${setup.redirecting_origin}/c/${hubId}/${cards.public_structured}/`, { waitUntil: "load" });
        check(page.url() === url(cards.public_structured), `landed on the cards origin (${redact(page.url())})`);
        check(response.status() === 200, "200 there");
      });
    }
  }
  console.log(`${browserName} ${version}`);
  await browser.close();
}

const failed = results.filter((r) => r.failure);
console.log("\n| browser | config | card | result |\n| --- | --- | --- | --- |");
for (const r of results) console.log(`| ${r.browser} | ${r.config} | ${r.card} | ${r.failure ? `FAIL: ${r.failure}` : r.skipped ? `SKIP: ${r.skipped}` : "PASS"} |`);
for (const r of results) {
  if (r.failure || r.warnings.length) {
    console.log(`\n${r.browser} / ${r.config} / ${r.card}:`);
    for (const c of r.checks) console.log(`  ${c}`);
    for (const e of r.errors) console.log(`  console error: ${e}`);
    for (const w of r.warnings) console.log(`  console warning: ${w}`);
    for (const f of r.failed) console.log(`  requestfailed: ${f}`);
    for (const n of r.navigations ?? []) console.log(`  navigation: ${n}`);
    for (const v of r.violations) console.log(`  violation: ${v}`);
  }
}
const skipped = results.filter((r) => r.skipped).length;
console.log(`\n${results.length - failed.length - skipped}/${results.length - skipped} PASS (${skipped} skipped) · actions at the hub: ${actions.length}`);
proxy?.close();
elsewhere.close();
process.exit(failed.length ? 1 : 0); // The "exit" handler stops the hub.
