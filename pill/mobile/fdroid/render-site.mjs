// Writes the landing page beside a built F-Droid repository: index.html from index.html.tmpl, repo-qr.svg and robots.txt.
// Fonts, logos and styles are inside the page, so it loads nothing from anywhere else, and nothing is fetched to make it.
//
//   node fdroid/render-site.mjs <site> <repository URL> <its key's SHA-256> <version name> <version code> <APK SHA-256>
//
// Needs Node 22.18 or newer, which reads the web client's QR encoder (TypeScript) as it is.

import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { qrSvg } from "../../client/app/src/qr.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const [site, url, key, versionName, versionCode, apkSha256] = process.argv.slice(2);
for (const [what, value, pattern] of [
  ["repository URL", url, /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*)*\/repo$/],
  ["key", key, /^[0-9a-f]{64}$/i],
  ["version name", versionName, /^[\w.+-]+$/],
  ["version code", versionCode, /^\d+$/],
  ["APK SHA-256", apkSha256, /^[0-9a-f]{64}$/],
]) if (!pattern.test(value ?? "")) throw new Error(`render-site: not a ${what}: ${value}`);

const fingerprint = key.toUpperCase();
const link = `${url}?fingerprint=${fingerprint}`;
const apk = `dev.pill.app_${versionCode}.apk`;
const grouped = (hex) => hex.match(/.{4}/g).join(" ");
const base64 = (path) => readFileSync(join(ROOT, path)).toString("base64");
// The page names each lockup once, on the link around the two.
const lockup = (name) => readFileSync(join(ROOT, "assets/brand", name), "utf8").trim()
  .replace(/<title>.*?<\/title>/, "").replace(' role="img" aria-label="pill.dev"', ' aria-hidden="true"');

const template = readFileSync(join(import.meta.dirname, "index.html.tmpl"), "utf8");
// The page's policy runs this one script, by its hash, so nothing may be filled in inside it.
const script = /<script>([\s\S]*?)<\/script>/.exec(template)[1];
if (/__[A-Z]/.test(script)) throw new Error("render-site: a placeholder inside the script");

const values = {
  ADD_URL: link.replace(/^https:/, "fdroidrepos:"),
  APK_SHA256: apkSha256,
  APK_SHA256_GROUPED: grouped(apkSha256),
  APK_SIZE: `${(statSync(join(site, "repo", apk)).size / 2 ** 20).toFixed(1)} MiB`,
  FONT_MONO: base64("pill/client/app/public/fonts/JetBrainsMono-latin.woff2"),
  FONT_SANS: base64("pill/client/app/public/fonts/InstrumentSans-latin.woff2"),
  LATEST_APK: apk,
  LOCKUP_ON_DARK: lockup("pill-dev-lockup-on-dark.svg"),
  LOCKUP_ON_LIGHT: lockup("pill-dev-lockup-on-light.svg"),
  REPO_FINGERPRINT: fingerprint,
  REPO_FINGERPRINT_GROUPED: grouped(fingerprint),
  REPO_URL: url,
  SCRIPT_SHA256: createHash("sha256").update(script).digest("base64"),
  VERSION_CODE: versionCode,
  VERSION_NAME: versionName,
};
const page = template.replace(/__([A-Z][A-Z0-9_]*?)__/g, (_, name) => {
  if (!(name in values)) throw new Error(`render-site: index.html.tmpl asks for ${name}`);
  return values[name];
});
writeFileSync(join(site, "index.html"), page);
writeFileSync(join(site, "repo-qr.svg"), `${qrSvg(link, { label: `Add ${url} to F-Droid` })}\n`);
writeFileSync(join(site, "robots.txt"), "User-agent: *\nDisallow: /repo/\n");
