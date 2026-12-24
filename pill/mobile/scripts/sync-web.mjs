#!/usr/bin/env node
// Puts the web client into the apps: checks `../client/app/dist` is a whole, self-contained build, runs
// `cap sync` (which copies it into `ios/App/App/public` and `android/app/src/main/assets/public`, with the config
// beside it), then checks what Capacitor wrote: bundled assets only, no remote `server.url`.
//
//   node scripts/sync-web.mjs            both apps
//   node scripts/sync-web.mjs ios        one
//
// It never builds the web client itself: `npm run build` in pill/client/app does, on the build sandbox.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MOBILE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DIST = resolve(MOBILE, "../client/app/dist");
export const APP_ID = "dev.pill.app";

/** Where `cap sync` writes each app's copy of the config. */
export const GENERATED = {
  ios: resolve(MOBILE, "ios/App/App/capacitor.config.json"),
  android: resolve(MOBILE, "android/app/src/main/assets/capacitor.config.json"),
};

/** A `<script>` or stylesheet loaded from another origin: App Review (2.5.2) and the bundled-only rule both refuse it. */
const REMOTE_CODE = /<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i;

/** What is wrong with a web build folder, in words; empty when it may be bundled. */
export function webBuildProblems(dist) {
  if (!existsSync(dist)) return [`no web build at ${dist}: run \`npm run build\` in pill/client/app first`];
  const index = join(dist, "index.html");
  if (!existsSync(index)) return [`${dist} has no index.html`];
  const problems = [];
  const html = readFileSync(index, "utf8");
  if (REMOTE_CODE.test(html)) problems.push("index.html loads a script or stylesheet from another origin: the app bundles everything");
  if (!/<script\b[^>]*type=["']module["'][^>]*src=["']\/?assets\//i.test(html)) problems.push("index.html names no bundled module script under assets/");
  const assets = join(dist, "assets");
  if (!existsSync(assets) || readdirSync(assets).length === 0) problems.push("dist/assets is empty");
  return problems;
}

/** What is wrong with the config `cap sync` wrote for an app, in words; empty when it is bundled-only. */
export function configProblems(text) {
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    return ["the generated capacitor.config.json is not JSON"];
  }
  const problems = [];
  if (config.appId !== APP_ID) problems.push(`appId is ${JSON.stringify(config.appId)}, not ${APP_ID}`);
  if (config.server?.url) problems.push("server.url is set: the app must load its bundled web client, never a remote one");
  if (config.server?.cleartext) problems.push("server.cleartext is set");
  if (config.android?.allowMixedContent) problems.push("android.allowMixedContent is set");
  // Capacitor logs every plugin call with its arguments (vault values among them) unless told not to.
  if (config.loggingBehavior !== "none") problems.push(`loggingBehavior is ${JSON.stringify(config.loggingBehavior)}, not "none"`);
  for (const p of ["ios", "android"]) {
    if (config[p]?.webContentsDebuggingEnabled !== false) problems.push(`${p}.webContentsDebuggingEnabled is not false`);
  }
  for (const [name, plugin] of Object.entries(config.plugins ?? {})) {
    if (/update|live|ota|deploy/i.test(name)) problems.push(`plugin ${name} looks like an in-app update: none in v1.0`);
    if (plugin && typeof plugin === "object" && "url" in plugin) problems.push(`plugin ${name} names a url`);
  }
  return problems;
}

function fail(problems) {
  for (const p of problems) console.error(`sync-web: ${p}`);
  process.exit(1);
}

function main(args) {
  const platforms = args.length ? args : ["ios", "android"];
  for (const p of platforms) if (!(p in GENERATED)) fail([`unknown platform ${p}: ios or android`]);
  const problems = webBuildProblems(DIST);
  if (problems.length) fail(problems);
  const cap = resolve(MOBILE, "node_modules/.bin/cap");
  if (!existsSync(cap)) fail(["no Capacitor CLI: run `npm ci` in pill/mobile first"]);
  for (const p of platforms) {
    const run = spawnSync(cap, ["sync", p], { cwd: MOBILE, stdio: "inherit" });
    if (run.status !== 0) fail([`cap sync ${p} failed (exit ${run.status})`]);
    if (!existsSync(GENERATED[p])) fail([`cap sync ${p} wrote no ${GENERATED[p]}`]);
    const bad = configProblems(readFileSync(GENERATED[p], "utf8"));
    if (bad.length) fail(bad.map((b) => `${p}: ${b}`));
    console.log(`sync-web: ${p} has the bundled web client`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));
