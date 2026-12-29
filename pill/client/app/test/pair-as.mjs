// Another screen paired with a test's hub as a person pairs one: a link of the hub's opened in a browser context of its own
// that says it is an iPhone, a Mac or any other, asked for by the app's own page there, and let in. What the hub then holds
// of it (its name, what it runs) is what that page said.

import { cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
export const AS = {
  mac: { ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36", touch: 0, width: 1280, height: 800 },
  iphone: { ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1", touch: 5, width: 390, height: 844 },
  // An iPad's Safari, which says it is a Mac's.
  ipad: { ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15", touch: 5, width: 834, height: 1194 },
};

/** Pairs one, renamed to `name` where given: its row at the hub, and its page, signed in and still open. */
export async function pairAs(app, { ua, touch, width, height }, name) {
  const had = new Set(rows(app.hub, "device").map((d) => d.id));
  const link = J(cmd(app.hub, "device.pair_link", { via: "local" })).match(/#k=[^"\\]+/)[0];
  const script = `globalThis.__PILL_TEST__ = true; for (const [k, v] of ${J([["userAgent", ua], ["maxTouchPoints", touch]])}) Object.defineProperty(Navigator.prototype, k, { configurable: true, get: () => v });`;
  const page = await app.page(`http://127.0.0.1:${app.port}/${link}`, { width, height, script });
  const soon = async (what, look) => {
    for (let i = 0; i < 300; i++) {
      const got = look();
      if (got) return got;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`never at the hub: ${what}`);
  };
  const asks = await soon("the screen asking to be let in", () => (rows(app.hub, "workspace")[0].pairing_requests ?? []).find((r) => r.state === "waiting"));
  cmd(app.hub, "device.approve_pairing", { request: asks.id });
  const made = await soon("the device let in", () => rows(app.hub, "device").find((d) => !had.has(d.id)));
  if (name) cmd(app.hub, "device.rename", { device: made.id, name });
  await page.until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27')`, 30_000);
  return { device: rows(app.hub, "device").find((d) => d.id === made.id), page };
}
