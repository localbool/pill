// Puts the app's own upload and download code (client/app/src/attach/transfer.ts) where
// scripts/bench-file-transfer/lib/client.mjs imports it, compiled by the app's own loader for tests
// (client/app/test/ts.mjs, which needs the app's `npm ci`). That folder's tsconfig.transfer.json can't: transfer.ts
// says words of the app, whose modules are imported as only a bundler finds them.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PILL = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const LOADER = pathToFileURL(resolve(PILL, "client/app/test/ts.mjs")).href;
const OUT = resolve(PILL, "scripts/bench-file-transfer/.build/app/src/attach/transfer.js");

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(
  OUT,
  `import { load } from ${JSON.stringify(LOADER)};\nconst transfer = await load("attach/transfer");\nexport const { uploadFile, readKeptPieces } = transfer;\n`,
);
const { uploadFile, readKeptPieces } = await import(pathToFileURL(OUT).href);
if (typeof uploadFile !== "function" || typeof readKeptPieces !== "function") throw new Error("transfer.ts no longer has uploadFile and readKeptPieces");
