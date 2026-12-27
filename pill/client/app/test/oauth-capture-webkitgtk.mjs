// WebKitGTK, the Linux app's engine, as far as oauth-capture-fallback-shots.mjs drives a browser: its MiniBrowser over
// WebKitWebDriver, behind the few calls of Playwright's that script makes. Playwright's own WebKit is another port of the
// engine and draws a board's `@scope` rules inside an open <details>, which this one does not.
//
// Needs a display (xvfb-run) and `webkit2gtk-driver`. WEBKITGTK_BROWSER names another MiniBrowser. A window's width is
// matched to the one asked for; its height is as near as the window's own bar leaves.

import { spawn } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { freePort } from "./browser.mjs";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The built app at `from`, copied to `to` with `script` run before any of its own; `to`. */
export function withScript(from, to, script) {
  cpSync(from, to, { recursive: true });
  const page = join(to, "index.html");
  const html = readFileSync(page, "utf8");
  if (!html.includes("<head>")) throw new Error(`${page} has no <head>`);
  writeFileSync(join(to, "before-the-app.js"), script);
  writeFileSync(page, html.replace("<head>", '<head><script src="/before-the-app.js"></script>'));
  return to;
}

function miniBrowser() {
  if (process.env.WEBKITGTK_BROWSER) return process.env.WEBKITGTK_BROWSER;
  for (const lib of ["/usr/lib/x86_64-linux-gnu", "/usr/lib/aarch64-linux-gnu", "/usr/libexec", "/usr/lib64"]) {
    if (!existsSync(lib)) continue;
    for (const d of readdirSync(lib).filter((d) => /^webkit(2)?gtk-/.test(d)).sort()) if (existsSync(join(lib, d, "MiniBrowser"))) return join(lib, d, "MiniBrowser");
  }
  throw new Error("no WebKitGTK MiniBrowser: apt-get install webkit2gtk-driver, or name one in WEBKITGTK_BROWSER");
}

export const webkitgtk = {
  async launch() {
    const binary = miniBrowser();
    const port = await freePort();
    const driver = spawn("WebKitWebDriver", [`--port=${port}`], { stdio: "ignore" });
    let failed;
    driver.on("error", (e) => (failed = e));
    const call = async (method, path, body) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
      const { value } = await r.json();
      if (!r.ok) throw new Error(`${path.split("/").pop()}: ${value?.error}: ${value?.message}`);
      return value;
    };
    for (let i = 0; ; i++) {
      if (failed) throw failed;
      if (await call("GET", "/status").then(() => true, () => false)) break;
      if (i === 100) throw new Error("WebKitWebDriver does not answer");
      await wait(100);
    }
    let version = "";
    const newContext = async ({ viewport }) => {
      const { sessionId, capabilities } = await call("POST", "/session", { capabilities: { alwaysMatch: { "webkitgtk:browserOptions": { binary, args: ["--automation"] } } } });
      version = capabilities.browserVersion;
      const at = `/session/${sessionId}`;
      const evaluate = (js) => call("POST", `${at}/execute/sync`, { script: `return (${js}\n);`, args: [] });
      const page = {
        evaluate,
        goto: (url) => call("POST", `${at}/url`, { url }),
        waitForTimeout: wait,
        async waitForFunction(js, _arg, { timeout }) {
          for (const end = Date.now() + timeout; ; await wait(100)) {
            // A page on its way to the next has nothing to ask yet.
            if (await evaluate(`!!(${js})`).catch(() => false)) return;
            if (Date.now() > end) throw new Error(`Timeout ${timeout}ms exceeded: ${js.slice(0, 160)}`);
          }
        },
        async screenshot({ path }) {
          writeFileSync(path, Buffer.from(await call("GET", `${at}/screenshot`), "base64"));
        },
      };
      // The window, then again by what its own bar and edges took of it.
      let { width, height } = viewport;
      for (let i = 0; i < 3; i++) {
        await call("POST", `${at}/window/rect`, { width, height });
        await wait(300);
        const [w, h] = await evaluate("[innerWidth, innerHeight]");
        if (w === viewport.width && h === viewport.height) break;
        ((width += viewport.width - w), (height += viewport.height - h));
      }
      // `withScript` did this already.
      return { newPage: async () => page, addInitScript: async () => {}, close: () => call("DELETE", at) };
    };
    const first = await newContext({ viewport: { width: 800, height: 600 } });
    await first.close();
    return { version: () => version, newContext, close: async () => void driver.kill("SIGTERM") };
  },
};
