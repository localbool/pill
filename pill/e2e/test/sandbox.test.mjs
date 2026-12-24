// Test 7 (P1-6, P2-4): the sandbox's environment carries no provider key or
// harness setting; copied credentials are scrubbed even with --keep.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createSandbox, scrubEnv } from "../lib/sandbox.mjs";
import { redact } from "../lib/secrets.mjs";

const LEAKS = { ANTHROPIC_API_KEY: "sk-ant-x", CLAUDE_CONFIG_DIR: "/home/me/.claude", CODEX_HOME: "/home/me/.codex", CLAUDECODE: "1", GEMINI_API_KEY: "g", OPENAI_API_KEY: "o", GOOGLE_APPLICATION_CREDENTIALS: "/c.json", OPENCODE_CONFIG: "/x", MUSE_TOKEN: "m", TBH_X: "t", AGY_HOME: "/a", GH_TOKEN: "gh", GITHUB_TOKEN: "gh", OPENROUTER_API_KEY: "or", BUN_INSPECT: "1", SIM_HOT: "9", PILL_HUB_DATA: "/p" };

test("sandbox.env() drops every provider and harness variable", () => {
  const saved = {};
  for (const [k, v] of Object.entries(LEAKS)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    const sb = createSandbox();
    const env = sb.env();
    for (const k of Object.keys(LEAKS)) assert.equal(env[k], undefined, `${k} leaked into the sandbox env`);
    assert.equal(env.HOME, sb.home);
    assert.ok(env.PATH, "PATH stays");
    assert.equal(env.PILL_E2E_RUN, sb.marker);
    assert.equal(scrubEnv({ ANTHROPIC_BASE_URL: "x", LANG: "C" }).LANG, "C");
    sb.cleanup();
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test("copied credentials are scrubbed even with --keep", () => {
  const sb = createSandbox({ keep: true });
  const homes = sb.dir("node", "homes", "antigravity", ".gemini");
  const cred = join(homes, "oauth_creds.json");
  writeFileSync(cred, "{}");
  sb.markSensitive(join(sb.root, "node", "homes"));
  mkdirSync(join(sb.root, "keep-me"), { recursive: true });
  assert.equal(sb.cleanup(), false, "--keep keeps the sandbox");
  assert.equal(existsSync(cred), false, "the copied credential is gone");
  assert.equal(existsSync(join(sb.root, "keep-me")), true);
  assert.equal(sb.cleanup({ force: true }), true);
  assert.equal(existsSync(sb.root), false);
});

test("redaction takes out Google keys, GitHub tokens, JWTs and Google refresh tokens", () => {
  const t = redact(`AIza${"a".repeat(35)} ghp_${"b".repeat(30)} gho_${"c".repeat(24)} eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl 1//0${"d".repeat(40)}`);
  assert.doesNotMatch(t, /a{35}|b{30}|c{24}|c2lnbmF0dXJl|d{40}/);
});
