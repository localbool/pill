// The demo's port as openApp reads it: `demo/run.mjs --port 0` binds a free port as it listens and says which in
// `app: http://127.0.0.1:<port>/`; openApp takes the port from that line in all the demo's stdout so far, since a chunk
// may split it. No Chrome and no hub: the parsing alone, and run.mjs refusing a port that is not one before it starts
// anything.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAppPort } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));

test("parseAppPort: the port in one whole line", () => {
  assert.equal(parseAppPort("app: http://127.0.0.1:43127/\n"), 43127);
});

test("parseAppPort: among the demo's other lines", () => {
  const text = "hub: clients at 127.0.0.1:41001, nodes at 127.0.0.1:41002\nseeded: 12 threads\napp: http://127.0.0.1:38211/\nrealistic: ready\n";
  assert.equal(parseAppPort(text), 38211);
});

test("parseAppPort: a line split across chunks is found only once whole, in the text gathered so far", () => {
  const chunks = ["hub: clients at 127.0.0.1:41001\napp: http://127.0", ".0.1:5", "1234", "/\nmore\n"];
  let text = "";
  const seen = [];
  for (const c of chunks) {
    text += c;
    seen.push(parseAppPort(text));
  }
  // `:5` and `:51234` without the closing `/` are not the port yet: no partial number is taken.
  assert.deepEqual(seen, [null, null, null, 51234]);
  // Any one chunk alone holds no whole line.
  for (const c of chunks) assert.equal(parseAppPort(c), null);
});

test("parseAppPort: lines that are not the app's address", () => {
  for (const text of [
    "",
    undefined,
    null,
    "hub: clients at 127.0.0.1:41001, nodes at 127.0.0.1:41002\n",
    "the hub stopped: 1\n",
    "app: http://localhost:8790/\n",
    "app: https://127.0.0.1:8790/\n",
    "webapp: http://127.0.0.1:8790/\n",
    "app: http://127.0.0.1:/\n",
    "app: http://127.0.0.1:0/\n",
    "app: http://127.0.0.1:70000/\n",
  ])
    assert.equal(parseAppPort(text), null, JSON.stringify(text));
});

test("parseAppPort: an explicit port and an ephemeral one read the same way", () => {
  assert.equal(parseAppPort("app: http://127.0.0.1:8790/\n"), 8790);
  assert.equal(parseAppPort("app: http://127.0.0.1:60999/\n"), 60999);
  // Chunks as Buffers, as a child's stdout gives them, appended to a string.
  assert.equal(parseAppPort("" + Buffer.from("app: http://127.0.0.1:") + Buffer.from("8791/\n")), 8791);
});

test("demo/run.mjs refuses a --port that is not one, before it starts anything", () => {
  for (const bad of ["abc", "-1", "65536", "1.5", ""]) {
    const r = spawnSync(process.execPath, [resolve(here, "../demo/run.mjs"), "--port", bad, "--dir", "/nonexistent/pill-port-test"], { encoding: "utf8", timeout: 30_000 });
    assert.notEqual(r.status, 0, `--port ${JSON.stringify(bad)} ran`);
    assert.match(r.stderr, /not a port/, r.stderr.slice(-2000));
  }
});
