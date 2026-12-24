#!/usr/bin/env node
// The reviewer pairing link of a deployed review hub, for its owner: the hub's key from its public /pill.json
// (no token there), and the token the owner set as the Worker secret, read from the environment or a file, never
// from the command line (where `ps` would show it). Prints the link, and a QR code of it when `qrencode` is
// installed, the link handed to it on its stdin, never in its arguments (where `ps` would show it too). It writes
// review-link.png beside this script, wherever it is run from, its owner's alone (0600) from the first byte: it
// holds the token, so keep it private; .gitignore and Dockerfile.dockerignore name it there.
//
//   PILL_HUB_REVIEW_TOKEN=pd_… node pair-link.mjs https://review-hub.pill.dev
//   node pair-link.mjs https://review-hub.pill.dev --token-file ~/.config/pill/review-token

import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tokenOk } from "./hub/settings.mjs";

const args = process.argv.slice(2);
const base = args.find((a) => !a.startsWith("--"));
const fileAt = args.indexOf("--token-file");
const fail = (why) => {
  console.error(`pair-link: ${why}`);
  process.exit(2);
};
if (!base) fail("give the hub's https address: node pair-link.mjs https://review-hub.example");
const url = new URL(base);
if (url.protocol !== "https:") fail("the hub's address is https");
const token = (fileAt >= 0 ? readFileSync(args[fileAt + 1], "utf8") : process.env.PILL_HUB_REVIEW_TOKEN ?? "").trim();
if (!tokenOk(token)) fail("the token (PILL_HUB_REVIEW_TOKEN or --token-file) is `pd_` and 32 to 128 letters or digits");

const answer = await fetch(new URL("/pill.json", url.origin), { headers: { accept: "application/json" } });
if (!answer.ok) fail(`${url.origin}/pill.json answered ${answer.status}: is the hub up?`);
const { hub_key: key } = await answer.json();
if (typeof key !== "string" || !key.startsWith("hpk_")) fail(`${url.origin}/pill.json named no hub key`);
const link = `${url.origin}/#k=${key}&t=${token}`;
console.log(link);
const qr = spawnSync("qrencode", ["-t", "ANSIUTF8"], { input: link, stdio: ["pipe", "inherit", "ignore"] });
if (qr.error) console.error("(install qrencode for a QR code of it)");
else {
  // Beside this script, never where it is run from: there .gitignore names it. Made anew, 0600 as it is created
  // (`wx`), so no copy of the token is ever readable by others, not even one an earlier run left.
  const png = fileURLToPath(new URL("review-link.png", import.meta.url));
  const made = spawnSync("qrencode", ["-o", "-", "-s", "10"], { input: link, stdio: ["pipe", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024 });
  if (made.status === 0 && made.stdout?.length) {
    rmSync(png, { force: true });
    writeFileSync(png, made.stdout, { mode: 0o600, flag: "wx" });
    console.error(`(its QR code: ${png})`);
  } else console.error("(qrencode made no PNG of it)");
}
