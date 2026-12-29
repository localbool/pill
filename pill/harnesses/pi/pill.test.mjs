// pill's extension for Pi, without Pi: the provider it registers from the
// run's environment, and the four thread tools it registers from the node's
// tool server (a stand-in here), each call going to that server with the
// thread's key. Run with `node --test pill/harnesses/pi/` (Node 22.18 or
// later reads the TypeScript as it is).

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import pill, { BASH_TIMEOUT_S, SHELL_TIMEOUT_RANGE_S, CAPS_CACHE_FILE, CAPS_CACHE_MAX_AGE_MS, CAPS_WAIT_MS, DEFAULT_CAPS, FALLBACK_CAPS, MODEL_FORMATS, PROVIDER, THREAD_TOOLS, UNKNOWN_CAPS, ToolLine, apiFor, bashTimeoutSeconds, bridged, claudeThinking, fetchGatewayCaps, gatewayCaps, modelCaps, modelIds, parseClaude, parseModelCapsEntry, providerConfig, readCachedCaps, registerThreadTools, shellTimeoutNote, withoutUpperBounds, withDefaultTimeout, withShellTimeoutNote, writeCachedCaps } from "./pill.ts";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Pi's folder for every start here is a scratch one: run inside a Pi thread, the run's own `PI_CODING_AGENT_DIR` is
// the node's shared Pi folder, whose `pill-caps.json` these tests must never write into.
const SCRATCH_AGENT_DIR = mkdtempSync(join(tmpdir(), "pill-agent-scratch-"));
process.env.PI_CODING_AGENT_DIR = SCRATCH_AGENT_DIR;
after(() => rmSync(SCRATCH_AGENT_DIR, { recursive: true, force: true }));

/**
 * A stand-in for the node's tool server: the key line first, then line-per-message JSON-RPC. `silent` answers
 * nothing; `change(tools, description)` lists other tools from then on and tells every connection so.
 */
async function toolServer({ key = "tk_thread", tools = THREAD_TOOLS, answer, silent = false, schema = { type: "object", properties: { title: { type: "string" } } } } = {}) {
  const seen = { keys: [], calls: [] };
  const sockets = new Set();
  let said = (name) => `${name} as the hub says it`;
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.setEncoding("utf8");
    let buffer = "";
    let keyed = false;
    socket.on("data", (chunk) => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        const message = JSON.parse(line);
        if (!keyed) {
          keyed = true;
          seen.keys.push(message.key);
          if (message.key !== key) socket.destroy();
          continue;
        }
        seen.calls.push(message);
        if (silent || message.id === undefined) continue;
        let result;
        if (message.method === "initialize") result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "stand-in" } };
        else if (message.method === "tools/list")
          result = { tools: [...tools, "pill_other"].map((name) => ({ name, description: said(name), inputSchema: schema })) };
        else if (message.method === "tools/call") result = answer ? answer(message.params) : { content: [{ type: "text", text: `did ${message.params.name}` }], structuredContent: { thread: "thr_new" } };
        // An answer of nothing: the call is held, never answered.
        if (result === undefined) continue;
        socket.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\n");
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const change = (now, description) => {
    tools = now;
    if (description) said = description;
    for (const socket of sockets) socket.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }) + "\n");
  };
  const close = () => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(resolve));
  };
  return { at: `127.0.0.1:${server.address().port}`, seen, change, close, open: () => sockets.size };
}

/**
 * A stand-in for the gateway's `GET /v1/models`: `answer(request)` gives `[status, body]` (a body that is a string is
 * sent as it is); `hang` takes the request and never answers. `seen` holds each request's path and headers.
 */
async function gatewayStandIn({ answer, hang = false } = {}) {
  const seen = [];
  const held = new Set();
  const server = createHttpServer((request, response) => {
    seen.push({ method: request.method, path: request.url, authorization: request.headers.authorization, accept: request.headers.accept });
    if (hang) {
      held.add(response);
      return;
    }
    const [status, body] = answer(request);
    response.writeHead(status, { "content-type": "application/json" });
    response.end(typeof body === "string" ? body : JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = () => {
    for (const response of held) response.destroy();
    server.closeAllConnections?.();
    return new Promise((resolve) => server.close(resolve));
  };
  return { address: `http://127.0.0.1:${server.address().port}/`, seen, close };
}

/** The gateway's list as it serves it: each format's fields, and what it knows of each model. */
const GATEWAY_LIST = {
  object: "list",
  data: [
    { id: "claude-opus-5-5", object: "model", type: "model", context_window: 1_000_000, max_output_tokens: 64_000, supports_reasoning: true, supports_vision: true, input_modalities: ["text", "image"] },
    { id: "gpt-6-codex", object: "model", context_window: 400_000, max_output_tokens: 128_000, supports_reasoning: true, supports_vision: true, input_modalities: ["text", "image"], supports_tools: true },
    { id: "deepseek-v4", object: "model", context_window: 163_840, max_output_tokens: 65_536, supports_reasoning: true, supports_vision: false, input_modalities: ["text"] },
    { id: "ergo-2", object: "model", context_window: 256_000, supports_reasoning: true },
    { id: "kimi-k3", object: "model", context_window: 262_144, max_output_tokens: 32_768, supports_reasoning: true },
    { id: "qwen4-coder", object: "model", supports_reasoning: true },
    { id: "glm-5", object: "model", context_window: 200_000, max_output_tokens: 128_000 },
    { id: "old-chat", object: "model", context_window: 16_000, supports_reasoning: false, supports_vision: false, input_modalities: ["text"] },
    { id: "Lab/Mixed-Case", object: "model", context_window: 32_000, max_output_tokens: 8_000 },
    { id: "lab/nothing-known", object: "model" },
  ],
  has_more: false,
};

/** A stand-in for Pi's extension API: what was registered, and which tools are active (a registered tool is). */
function fakePi() {
  const pi = { providers: {}, tools: {}, handlers: {}, active: [] };
  pi.registerProvider = (name, config) => (pi.providers[name] = config);
  pi.registerTool = (tool) => {
    pi.tools[tool.name] = tool;
    if (!pi.active.includes(tool.name)) pi.active.push(tool.name);
  };
  pi.getActiveTools = () => [...pi.active];
  pi.setActiveTools = (names) => (pi.active = names.filter((name) => name in pi.tools));
  pi.on = (event, handler) => (pi.handlers[event] = handler);
  return pi;
}

test("the ids of a list are trimmed, none blank, none twice, the run's model first", () => {
  assert.deepEqual(modelIds(" a, b ,,a, c ", "b"), ["b", "a", "c"]);
  assert.deepEqual(modelIds(undefined, "x"), ["x"]);
  assert.deepEqual(modelIds("", undefined), []);
});

test("the gateway's format picks Pi's API: Messages at the gateway, Responses under /v1", () => {
  assert.deepEqual(apiFor("messages", "http://127.0.0.1:9/"), { api: "anthropic-messages", baseUrl: "http://127.0.0.1:9" });
  assert.deepEqual(apiFor("responses", "http://127.0.0.1:9"), { api: "openai-responses", baseUrl: "http://127.0.0.1:9/v1" });
  assert.deepEqual(apiFor(undefined, "http://g"), { api: "anthropic-messages", baseUrl: "http://g" });
  // Chat completions (a model a pill-router serves in them alone): OpenAI's completions API under `/v1`.
  assert.deepEqual(apiFor(" chat ", "http://127.0.0.1:9/"), { api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1" });
  // The other names the node may give each, in any case.
  assert.deepEqual(apiFor("Anthropic", "http://g"), { api: "anthropic-messages", baseUrl: "http://g" });
  assert.deepEqual(apiFor("OPENAI", "http://g"), { api: "openai-responses", baseUrl: "http://g/v1" });
  assert.deepEqual(apiFor("chat_completions", "http://g"), { api: "openai-completions", baseUrl: "http://g/v1" });
  assert.deepEqual(apiFor("   ", "http://g"), { api: "anthropic-messages", baseUrl: "http://g" }, "blank is none");
  // Every format it says it speaks, it speaks.
  for (const format of MODEL_FORMATS) assert.ok(apiFor(format, "http://g").api, format);
});

test("a format the extension does not speak stops it, said, never sent as Messages", () => {
  for (const format of ["gemini", "google", "chat-completions", "bedrock"]) {
    assert.throws(() => apiFor(format, "http://g"), (error) => {
      assert.match(error.message, new RegExp(`"${format}"`));
      assert.match(error.message, /PILL_MODEL_FORMAT/);
      assert.match(error.message, /pill-extension/);
      // Both ways out: an up-to-date copy, or a model on a wire Pi speaks.
      assert.match(error.message, /bring agent\/extensions\/pill\.ts up to date/);
      assert.match(error.message, /run Pi on a model served over Messages, Responses or chat completions/);
      return true;
    });
  }
  const env = { PILL_MODELS_AT: "http://127.0.0.1:4000", PILL_MODEL_KEY: "pill-thread-token", PILL_MODEL: "glm-5", PILL_MODEL_FORMAT: "gemini" };
  assert.throws(() => providerConfig(env), /"gemini"/);
  // Off the gateway the format is never read.
  assert.equal(providerConfig({ ...env, PILL_MODEL_KEY: "" }), null);
});

test("a run on a chat-only model registers the pill provider for chat completions", () => {
  const env = { PILL_MODELS_AT: "http://127.0.0.1:4000", PILL_MODEL_KEY: "pill-thread-token", PILL_MODEL: "glm-5", PILL_API_MODELS: "glm-5,qwen-4", PILL_MODEL_FORMAT: "chat" };
  const config = providerConfig(env);
  assert.equal(config.api, "openai-completions");
  assert.equal(config.baseUrl, "http://127.0.0.1:4000/v1");
  assert.deepEqual(config.models.map((m) => m.id), ["glm-5", "qwen-4"]);
  assert.ok(!JSON.stringify(config).includes("pill-thread-token"));
});

test("the pill provider comes from the run's environment, its key read when a request is made", () => {
  const env = { PILL_MODELS_AT: "http://127.0.0.1:4000", PILL_MODEL_KEY: "pill-thread-token", PILL_MODEL: "lyber-large", PILL_API_MODELS: "shared,lyber-large", PILL_MODEL_FORMAT: "messages" };
  const config = providerConfig(env, {});
  assert.equal(config.baseUrl, "http://127.0.0.1:4000");
  assert.equal(config.api, "anthropic-messages");
  assert.equal(config.apiKey, "$PILL_MODEL_KEY", "never the token itself");
  assert.ok(!JSON.stringify(config).includes("pill-thread-token"));
  assert.deepEqual(config.models.map((m) => m.id), ["lyber-large", "shared"]);
  // Nothing said of them by the gateway: what most models of today take, never less.
  for (const model of config.models) {
    assert.deepEqual({ reasoning: model.reasoning, input: model.input, contextWindow: model.contextWindow, maxTokens: model.maxTokens }, DEFAULT_CAPS);
  }
  // The gateway not asked at all: never more than a model may take.
  for (const model of providerConfig(env).models) {
    assert.deepEqual({ reasoning: model.reasoning, input: model.input, contextWindow: model.contextWindow, maxTokens: model.maxTokens }, FALLBACK_CAPS);
  }
  // On its own account (no gateway, no token): no provider.
  assert.equal(providerConfig({ ...env, PILL_MODELS_AT: "" }), null);
  assert.equal(providerConfig({ ...env, PILL_MODEL_KEY: undefined }), null);
  assert.equal(providerConfig({ ...env, PILL_MODEL: "", PILL_API_MODELS: "" }), null);
});

test("a Claude model's family and version are read however its provider writes its id", () => {
  for (const [id, family, version] of [
    ["claude-opus-5-6", "opus", [5, 6]],
    ["anthropic/claude-opus-5.6", "opus", [5, 6]],
    ["~Anthropic/Claude-Opus-5.6:thinking", "opus", [5, 6]],
    ["claude-sonnet-5-6[1m]", "sonnet", [5, 6]],
    ["us.anthropic.claude-opus-5-5-v1:0", "opus", [5, 5]],
    ["arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-haiku-5-5-v1:0", "haiku", [5, 5]],
    ["publishers/anthropic/models/claude-opus-5@20261001", "opus", [5, 0]],
    ["claude-opus-5-20260101", "opus", [5, 0]],
    ["claude-3-5-sonnet-20241022", "sonnet", [3, 5]],
    ["anthropic/claude-4.7-opus-20260416", "opus", [4, 7]],
    ["~anthropic/claude-opus-latest", "opus", [5, 6]],
    ["~anthropic/claude-sonnet-latest", "sonnet", [5, 6]],
    ["~anthropic/claude-haiku-latest", "haiku", [5, 6]],
    ["claude-opus-latest", "opus", [5, 6]],
    ["claude-sonnet-latest", "sonnet", [5, 6]],
    ["claude-haiku-latest", "haiku", [5, 6]],
    // A version of its own is the one it is.
    ["claude-3-5-sonnet-latest", "sonnet", [3, 5]],
    ["claude-opus-4-7-latest", "opus", [4, 7]],
    ["claude-opus", "opus", undefined],
    ["claude-mythos-latest", "mythos", undefined],
    ["claude-latest", undefined, undefined],
    ["claude-fable", "fable", undefined],
    ["claude-mythos-preview", "mythos", undefined],
    ["anthropic.claude-v2:1", undefined, undefined],
  ]) {
    const read = parseClaude(id);
    assert.deepEqual([read?.family, read?.version], [family, version], id);
  }
  for (const id of ["gpt-6-sol", "glm-5", "house-large", "qwen-claude-4.7-opus-distill", "notclaude-opus-5-6", "claude", ""]) assert.equal(parseClaude(id), undefined, id);
});

test("a Claude model that thinks by effort is registered so on the Messages API, and no other model is", () => {
  const levels = { minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };
  const always = { compat: { forceAdaptiveThinking: true, supportsTemperature: false }, thinkingLevelMap: { off: null, ...levels } };
  const mayStop = { compat: { forceAdaptiveThinking: true, supportsTemperature: false }, thinkingLevelMap: levels };
  const either = { compat: { forceAdaptiveThinking: true }, thinkingLevelMap: { max: "max" } };
  const wanted = [
    [always, ["anthropic/claude-opus-5.6", "anthropic/claude-sonnet-5.6", "claude-opus-5-6", "claude-sonnet-5-6", "claude-opus-5-6[1m]", "anthropic/claude-opus-5.6:beta", "us.anthropic.claude-opus-5-5-v1:0", "claude-sonnet-5-5@20261001", "claude-fable-5-2", "claude-fable", "claude-mythos-5", "claude-opus-6", "claude-haiku-6", "~anthropic/claude-opus-latest", "~anthropic/claude-sonnet-latest", "claude-opus-latest", "claude-sonnet-latest"]],
    [mayStop, ["claude-opus-4-7", "anthropic/claude-opus-4.8", "claude-opus-5", "claude-sonnet-5", "claude-opus-5-20260101", "claude-haiku-5-5", "anthropic/claude-haiku-5.5", "~anthropic/claude-haiku-latest", "claude-haiku-latest"]],
    [either, ["claude-opus-4-6", "anthropic/claude-sonnet-4.6"]],
    [undefined, ["claude-sonnet-4-5", "claude-sonnet-4-5-20250929", "claude-opus-4-20250514", "claude-3-5-sonnet-20241022", "claude-3-5-sonnet-latest", "claude-instant-1", "anthropic.claude-v2:1", "claude-mythos-preview", "gpt-6-sol", "glm-5", "house-large", "qwen-claude-4.7-opus-distill"]],
  ];
  for (const [thinking, ids] of wanted) {
    for (const id of ids) {
      assert.deepEqual(claudeThinking(id), thinking, id);
      const on = (format) => providerConfig({ PILL_MODELS_AT: "http://g", PILL_MODEL_KEY: "k", PILL_MODEL: id, PILL_MODEL_FORMAT: format }, {}).models[0];
      for (const format of ["messages", undefined]) {
        const model = on(format);
        assert.deepEqual(model.compat, thinking?.compat, id);
        assert.deepEqual(model.thinkingLevelMap, thinking?.thinkingLevelMap, id);
        assert.equal("compat" in model, thinking !== undefined, id);
      }
      // The other formats say how a model thinks in their own way.
      for (const format of ["responses", "chat"]) {
        assert.ok(!("compat" in on(format)) && !("thinkingLevelMap" in on(format)), `${id} in ${format}`);
      }
    }
  }
  assert.ok(!JSON.stringify(wanted.flatMap(([, ids]) => ids.map(claudeThinking))).includes("supportsMidConvoEffort"));
});

test("the four thread tools are registered from the node's tool server, and a call goes there with the thread's key", async () => {
  const server = await toolServer();
  const pi = fakePi();
  const line = new ToolLine(server.at, "tk_thread");
  try {
    const registered = await registerThreadTools(pi, line);
    assert.deepEqual(registered, [...THREAD_TOOLS]);
    assert.deepEqual(Object.keys(pi.tools).sort(), [...THREAD_TOOLS].sort(), "only the thread tools, not the others the hub lists");
    assert.equal(pi.tools.thread_create.description, "thread_create as the hub says it");
    assert.equal(pi.tools.thread_create.label, "Start a thread");
    const result = await pi.tools.thread_create.execute("call_1", { title: "Look at the logs" });
    assert.deepEqual(result, { content: [{ type: "text", text: "did thread_create" }], details: { thread: "thr_new" } });
    assert.deepEqual(server.seen.keys, ["tk_thread"]);
    const call = server.seen.calls.find((c) => c.method === "tools/call");
    assert.deepEqual(call.params, { name: "thread_create", arguments: { title: "Look at the logs" } });
  } finally {
    line.close();
    await server.close();
  }
});

test("a thread tool's schema reaches the model without a bound to cut at, and an over-long argument reaches the hub whole", async () => {
  const schema = {
    type: "object",
    properties: {
      text: { type: "string", maxLength: 8000, description: "At most 8,000 characters." },
      tags: { type: "array", maxItems: 2, items: { type: "string", maxLength: 3 } },
      to: { anyOf: [{ type: "object", properties: { thread: { type: "string", maxLength: 30, pattern: "^thr_" } }, maxProperties: 2 }, { type: "null" }] },
      limits: { type: "object", properties: { maxLength: { type: "integer", maximum: 10 } } },
    },
    required: ["text"],
  };
  const server = await toolServer({ schema, answer: (params) => ({ content: [{ type: "text", text: String(params.arguments.text.length) }] }) });
  const pi = fakePi();
  const line = new ToolLine(server.at, "tk_thread");
  try {
    await registerThreadTools(pi, line);
    assert.deepEqual(pi.tools.thread_send.parameters, {
      type: "object",
      properties: {
        text: { type: "string", description: "At most 8,000 characters." },
        tags: { type: "array", items: { type: "string" } },
        to: { anyOf: [{ type: "object", properties: { thread: { type: "string", pattern: "^thr_" } } }, { type: "null" }] },
        limits: { type: "object", properties: { maxLength: { type: "integer", maximum: 10 } } },
      },
      required: ["text"],
    });
    const long = "y".repeat(8999) + "Z";
    const result = await pi.tools.thread_send.execute("call_1", { text: long });
    assert.deepEqual(result.content, [{ type: "text", text: "9000" }]);
    const call = server.seen.calls.find((c) => c.method === "tools/call");
    assert.equal(call.params.arguments.text, long);
  } finally {
    line.close();
    await server.close();
  }
  // A schema with nothing to drop is the same object; the server's own is never changed.
  const plain = { type: "object", properties: { title: { type: "string" } } };
  assert.equal(withoutUpperBounds(plain), plain);
  const bounded = { type: "object", properties: { title: { type: "string", maxLength: 5 } } };
  withoutUpperBounds(bounded);
  assert.equal(bounded.properties.title.maxLength, 5);
});

test("a refusal from the hub is the tool's error", async () => {
  const server = await toolServer({ answer: () => ({ isError: true, content: [{ type: "text", text: "no such thread" }] }) });
  const pi = fakePi();
  const line = new ToolLine(server.at, "tk_thread");
  try {
    await registerThreadTools(pi, line);
    await assert.rejects(pi.tools.thread_send.execute("call_2", { thread: "thr_x", text: "hi" }), /no such thread/);
  } finally {
    line.close();
    await server.close();
  }
});

test("loaded by Pi: the provider and the tools from the environment; a tool server that is not there leaves Pi running", async () => {
  const server = await toolServer();
  const saved = { ...process.env };
  try {
    Object.assign(process.env, {
      PILL_MODELS_AT: "http://127.0.0.1:1",
      PILL_MODEL_KEY: "pill-thread-token",
      PILL_MODEL: "lyber-large",
      PILL_API_MODELS: "lyber-large",
      PILL_MODEL_FORMAT: "responses",
      PILL_TOOLS_AT: server.at,
      PILL_TOOLS_KEY: "tk_thread",
    });
    const pi = fakePi();
    await pill(pi);
    assert.equal(pi.providers[PROVIDER].api, "openai-responses");
    assert.deepEqual(Object.keys(pi.tools).sort(), [...THREAD_TOOLS].sort());
    pi.handlers.session_shutdown?.();

    // Nothing listening: said on stderr, never thrown.
    process.env.PILL_TOOLS_AT = "127.0.0.1:1";
    const lone = fakePi();
    await pill(lone);
    assert.deepEqual(Object.keys(lone.tools), []);
    assert.ok(lone.providers[PROVIDER], "the provider is still there");
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await server.close();
  }
});

test("where the engine bridges the node's tool server into Pi, the thread tools are not given twice", async () => {
  assert.equal(bridged({ ZERON_PI_MCP: JSON.stringify({ name: "zeron", command: "z", args: [] }) }), false);
  assert.equal(bridged({ ZERON_PI_MCP_1: JSON.stringify({ name: "pill", command: "pill-node", args: ["tools"] }) }), true);
  assert.equal(bridged({ ZERON_PI_MCP_2: "not json" }), false);
  const server = await toolServer();
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { PILL_TOOLS_AT: server.at, PILL_TOOLS_KEY: "tk_thread", ZERON_PI_MCP_1: JSON.stringify({ name: "pill", command: "pill-node", args: ["tools"] }) });
    const pi = fakePi();
    await pill(pi);
    assert.deepEqual(Object.keys(pi.tools), []);
    assert.deepEqual(server.seen.keys, [], "not even connected");
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await server.close();
  }
});

test("a model the gateway says nothing of thinks, reads images, and has a 200K context and 32K answers", () => {
  assert.deepEqual(DEFAULT_CAPS, { reasoning: true, input: ["text", "image"], contextWindow: 200_000, maxTokens: 32_000 });
  assert.deepEqual(UNKNOWN_CAPS, DEFAULT_CAPS, "the earlier name, the same");
  assert.equal(CAPS_WAIT_MS, 3_000);
  // No family is guessed any more: a new model, an old name, a router's: the defaults alike.
  for (const id of ["claude-opus-5-5", "gpt-6-sol", "ergo-2", "deepseek-v4", "ling-3", "kimi-k3", "qwen4", "glm-5", "claude-3-haiku-20240307", "lyber-large", "o", ""]) {
    assert.deepEqual(modelCaps(id, {}), DEFAULT_CAPS, id);
  }
  // A copy each time: a model's caps changed by Pi change no other's, nor the defaults.
  modelCaps("lyber-large", {}).input.push("pdf");
  assert.deepEqual(modelCaps("lyber-large", {}).input, ["text", "image"]);
  assert.deepEqual(DEFAULT_CAPS.input, ["text", "image"]);
});

test("a gateway that could not be asked leaves every model text alone and no thinking, never more than it may take", () => {
  assert.deepEqual(FALLBACK_CAPS, { reasoning: false, input: ["text"], contextWindow: 200_000, maxTokens: 32_000 });
  for (const id of ["claude-opus-5-5", "gpt-6-sol", "old-chat", "lyber-large", ""]) {
    assert.deepEqual(modelCaps(id), FALLBACK_CAPS, id);
    assert.deepEqual(modelCaps(id, undefined), FALLBACK_CAPS, id);
  }
  // A copy each time.
  modelCaps("x").input.push("image");
  assert.deepEqual(FALLBACK_CAPS.input, ["text"]);
  assert.deepEqual(modelCaps("x").input, ["text"]);
});

test("the gateway's last answer is kept in Pi's folder and used when it does not answer; nothing kept, the fallback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pill-caps-"));
  try {
    const registry = Object.create(null);
    for (const entry of GATEWAY_LIST.data) registry[entry.id] = parseModelCapsEntry(entry);
    registry["__proto__"] = { contextWindow: 9_999 };
    writeCachedCaps(dir, "http://127.0.0.1:4000/", registry, 1_000);
    const file = readFileSync(join(dir, CAPS_CACHE_FILE), "utf8");
    assert.ok(!file.includes("token") && !file.includes("Bearer"), "only what each model takes");
    assert.equal(statSync(join(dir, CAPS_CACHE_FILE)).mode & 0o777, 0o600, "read and written by its owner alone");
    assert.deepEqual(readdirSync(dir), [CAPS_CACHE_FILE], "nothing half-written left behind");
    // Found by its address whatever its case or trailing slash, read again as the gateway's list is.
    const kept = readCachedCaps(dir, "HTTP://127.0.0.1:4000", 2_000);
    assert.equal(Object.getPrototypeOf(kept), null);
    assert.deepEqual(kept["claude-opus-5-5"], registry["claude-opus-5-5"]);
    assert.deepEqual(kept["old-chat"], { contextWindow: 16_000, reasoning: false, input: ["text"] });
    assert.equal(kept["__proto__"].contextWindow, 9_999);
    assert.equal({}.contextWindow, undefined, "Object.prototype untouched");
    assert.deepEqual(modelCaps("claude-opus-5-5", kept), { reasoning: true, input: ["text", "image"], contextWindow: 1_000_000, maxTokens: 64_000 });
    // Another gateway's, an old one, one from the future, none: nothing.
    assert.equal(readCachedCaps(dir, "http://elsewhere", 2_000), undefined);
    assert.equal(readCachedCaps(dir, "http://127.0.0.1:4000", 1_000 + CAPS_CACHE_MAX_AGE_MS + 1), undefined);
    assert.equal(readCachedCaps(dir, "http://127.0.0.1:4000", 1_000 - 120_000), undefined);
    assert.equal(readCachedCaps(join(dir, "missing"), "http://127.0.0.1:4000", 2_000), undefined);
    // Another gateway's answer kept beside it, both found.
    writeCachedCaps(dir, "http://other", { m: { reasoning: false } }, 1_500);
    assert.deepEqual({ ...readCachedCaps(dir, "http://other", 2_000) }, { m: { reasoning: false } });
    assert.ok(readCachedCaps(dir, "http://127.0.0.1:4000", 2_000)["claude-opus-5-5"]);
    // A file that is not what was written is no answer, and is written over.
    writeFileSync(join(dir, CAPS_CACHE_FILE), "{not json");
    assert.equal(readCachedCaps(dir, "http://other", 2_000), undefined);
    writeFileSync(join(dir, CAPS_CACHE_FILE), JSON.stringify({ gateways: { "http://x": { at: 1_000, models: { a: { reasoning: "yes", input: [1], contextWindow: -5 } } } } }));
    assert.deepEqual({ ...readCachedCaps(dir, "http://x", 2_000) }, { a: {} }, "what is not a count or a flag is no word at all");
    // A folder that cannot be written keeps nothing, never thrown.
    writeCachedCaps(join(dir, CAPS_CACHE_FILE, "inside-a-file"), "http://y", { a: {} });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Through `gatewayCaps`: an answer is kept; then the gateway gone, the kept one; nothing kept, none.
  const home = mkdtempSync(join(tmpdir(), "pill-caps-"));
  const gateway = await gatewayStandIn({ answer: () => [200, GATEWAY_LIST] });
  try {
    const fresh = await gatewayCaps(gateway.address, "t", home);
    assert.equal(fresh.live, true);
    assert.deepEqual(fresh.registry["old-chat"], { contextWindow: 16_000, reasoning: false, input: ["text"] });
    assert.deepEqual({ ...readCachedCaps(home, gateway.address) }, { ...fresh.registry });
  } finally {
    await gateway.close();
  }
  try {
    const refusing = await gatewayStandIn({ answer: () => [503, { error: "down" }] });
    try {
      const kept = await gatewayCaps(refusing.address, "t", home);
      assert.equal(kept, undefined, "another address: nothing kept for it");
    } finally {
      await refusing.close();
    }
    const kept = await gatewayCaps(gateway.address, "t", home, 300);
    assert.equal(kept.live, false, "kept, not said now");
    assert.deepEqual(modelCaps("claude-opus-5-5", kept.registry, kept.live), { reasoning: true, input: ["text", "image"], contextWindow: 1_000_000, maxTokens: 64_000 }, "its last answer");
    assert.equal(await gatewayCaps(gateway.address, "t", undefined, 300), undefined, "no folder: nothing kept");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a model the kept answer does not list takes the fallback while the gateway is not answering, never the defaults", async () => {
  const home = mkdtempSync(join(tmpdir(), "pill-caps-"));
  try {
    // Kept from another thread's start (Pi's folder is the node's): `other-model` alone.
    writeCachedCaps(home, "http://127.0.0.1:1/", { "other-model": { reasoning: true, input: ["text", "image"], contextWindow: 400_000 } });
    const kept = await gatewayCaps("http://127.0.0.1:1/", "t", home, 300);
    assert.equal(kept.live, false);
    assert.deepEqual(modelCaps("text-only-new-model", kept.registry, kept.live), FALLBACK_CAPS);
    assert.deepEqual(modelCaps("other-model", kept.registry, kept.live), { reasoning: true, input: ["text", "image"], contextWindow: 400_000, maxTokens: 32_000 });
    // The same registry said now: a model it does not list is one it said nothing of.
    assert.deepEqual(modelCaps("text-only-new-model", kept.registry, true), DEFAULT_CAPS);
    const config = providerConfig({ PILL_MODELS_AT: "http://127.0.0.1:1/", PILL_MODEL_KEY: "k", PILL_MODEL: "text-only-new-model", PILL_API_MODELS: "other-model" }, kept.registry, kept.live);
    assert.deepEqual(config.models.map((m) => [m.id, m.reasoning, m.input.join("+")]), [["text-only-new-model", false, "text"], ["other-model", true, "text+image"]]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the media the gateway says a model takes are kept beside its input, never told to Pi", () => {
  const entry = { id: "gemini-4-neon", supports_vision: true, input_modalities: ["text", "image", "pdf", "audio", "video", "file", "hologram"] };
  assert.deepEqual(parseModelCapsEntry(entry), { input: ["text", "image"], media: ["pdf", "audio", "video"] });
  assert.deepEqual(parseModelCapsEntry({ input_modalities: ["Document", "text"] }), { input: ["text"], media: ["pdf"] });
  // None said: none kept (deny by default), as before.
  assert.deepEqual(parseModelCapsEntry({ input_modalities: ["text", "image"] }), { input: ["text", "image"] });
  assert.deepEqual(parseModelCapsEntry({ supports_vision: true, media: [7, "audio"] }), { input: ["text", "image"], media: ["audio"] });
  // A kept answer reads back the same.
  const caps = parseModelCapsEntry(entry);
  assert.deepEqual(parseModelCapsEntry(JSON.parse(JSON.stringify(caps))), caps);
  // Pi's model takes text and images alone, whatever the gateway said of media.
  const told = modelCaps("gemini-4-neon", { "gemini-4-neon": caps });
  assert.deepEqual(told.input, ["text", "image"]);
  assert.equal("media" in told, false);
});

test("an entry of the gateway's list is read for what it says alone", () => {
  assert.deepEqual(parseModelCapsEntry(GATEWAY_LIST.data[0]), { contextWindow: 1_000_000, maxTokens: 64_000, reasoning: true, input: ["text", "image"] });
  assert.deepEqual(parseModelCapsEntry(GATEWAY_LIST.data[7]), { contextWindow: 16_000, reasoning: false, input: ["text"] });
  assert.deepEqual(parseModelCapsEntry({ id: "x" }), {});
  // Other names for the same.
  assert.deepEqual(parseModelCapsEntry({ contextWindow: 9_000, maxTokens: 900, reasoning: false, input: ["text"] }), { contextWindow: 9_000, maxTokens: 900, reasoning: false, input: ["text"] });
  assert.deepEqual(parseModelCapsEntry({ max_input_tokens: 5_000, max_tokens: 500 }), { contextWindow: 5_000, maxTokens: 500 });
  assert.deepEqual(parseModelCapsEntry({ context_length: 7_000, max_completion_tokens: 700 }), { contextWindow: 7_000, maxTokens: 700 });
  assert.deepEqual(parseModelCapsEntry({ supports_vision: false }), { input: ["text"] });
  assert.deepEqual(parseModelCapsEntry({ supports_vision: true }), { input: ["text", "image"] });
  // What is not a count of tokens, or not a flag, is no word at all.
  assert.deepEqual(parseModelCapsEntry({ context_window: "200000", max_output_tokens: -1, supports_reasoning: "yes", input_modalities: [] }), {});
  assert.deepEqual(parseModelCapsEntry({ context_window: 1.5, max_output_tokens: Infinity, supports_reasoning: null, input_modalities: [1] }), {});
  assert.deepEqual(parseModelCapsEntry({ context_window: 0, max_output_tokens: NaN }), {});
  for (const nothing of [null, undefined, 7, "x", []]) assert.deepEqual(parseModelCapsEntry(nothing), {});
});

test("what the gateway says of each model is what Pi is told, the rest the defaults", () => {
  const registry = {};
  for (const entry of GATEWAY_LIST.data) registry[entry.id] = parseModelCapsEntry(entry);
  const caps = (id) => {
    const { reasoning, contextWindow, maxTokens, input } = modelCaps(id, registry);
    return [reasoning, contextWindow, maxTokens, input.join("+")];
  };
  assert.deepEqual(caps("claude-opus-5-5"), [true, 1_000_000, 64_000, "text+image"]);
  assert.deepEqual(caps("gpt-6-codex"), [true, 400_000, 128_000, "text+image"]);
  assert.deepEqual(caps("deepseek-v4"), [true, 163_840, 65_536, "text"]);
  assert.deepEqual(caps("ergo-2"), [true, 256_000, 32_000, "text+image"], "an answer's limit unsaid: the default");
  assert.deepEqual(caps("kimi-k3"), [true, 262_144, 32_768, "text+image"]);
  assert.deepEqual(caps("qwen4-coder"), [true, 200_000, 32_000, "text+image"]);
  assert.deepEqual(caps("glm-5"), [true, 200_000, 128_000, "text+image"]);
  assert.deepEqual(caps("old-chat"), [false, 16_000, 8_000, "text"], "said not to think, nor read images; a small window halves for the answer");
  // A small window and no answer's limit: half of it, at least 1024, never past the default.
  assert.deepEqual(modelCaps("w", { w: { contextWindow: 1_000 } }).maxTokens, 1_024);
  assert.deepEqual(modelCaps("w", { w: { contextWindow: 50_000 } }).maxTokens, 25_000);
  assert.deepEqual(modelCaps("w", { w: { contextWindow: 64_000 } }).maxTokens, 32_000);
  // An answer's limit past its window: the window.
  assert.deepEqual(modelCaps("w", { w: { contextWindow: 10_000, maxTokens: 50_000 } }).maxTokens, 10_000);
  // Found whatever its case, the exact name first.
  assert.deepEqual(caps("lab/mixed-case"), [true, 32_000, 8_000, "text+image"]);
  assert.deepEqual(caps("LAB/MIXED-CASE"), [true, 32_000, 8_000, "text+image"]);
  assert.equal(modelCaps("a", { a: { contextWindow: 1_111 }, A: { contextWindow: 2_222 } }).contextWindow, 1_111);
  assert.deepEqual(modelCaps("lab/nothing-known", registry), DEFAULT_CAPS);
  assert.deepEqual(modelCaps("not-listed", registry), DEFAULT_CAPS, "the gateway answered and said nothing of it: its own default");
  // The provider's models, each with what the gateway said.
  const config = providerConfig({ PILL_MODELS_AT: "http://g", PILL_MODEL_KEY: "k", PILL_MODEL: "claude-opus-5-5", PILL_API_MODELS: "old-chat,unknown-new" }, registry);
  assert.deepEqual(config.models.map((m) => [m.id, m.reasoning, m.contextWindow, m.maxTokens]), [["claude-opus-5-5", true, 1_000_000, 64_000], ["old-chat", false, 16_000, 8_000], ["unknown-new", true, 200_000, 32_000]]);
  assert.ok(!JSON.stringify(config).includes('"k"'), "never the token itself");
});

test("the gateway's list is asked with the thread's token; one that refuses, is late or is not there gives nothing known", async () => {
  const gateway = await gatewayStandIn({ answer: (request) => (request.url === "/v1/models" && request.headers.authorization === "Bearer pill-thread-token" ? [200, GATEWAY_LIST] : [401, { error: { message: "no" } }]) });
  try {
    const registry = await fetchGatewayCaps(gateway.address, "pill-thread-token");
    assert.deepEqual(gateway.seen, [{ method: "GET", path: "/v1/models", authorization: "Bearer pill-thread-token", accept: "application/json" }]);
    assert.deepEqual(registry["claude-opus-5-5"], { contextWindow: 1_000_000, maxTokens: 64_000, reasoning: true, input: ["text", "image"] });
    assert.deepEqual(registry["gpt-6-codex"], { contextWindow: 400_000, maxTokens: 128_000, reasoning: true, input: ["text", "image"] });
    assert.deepEqual(registry["lab/nothing-known"], {});
    assert.equal(Object.getPrototypeOf(registry), null, "an object of no prototype");
    assert.deepEqual(Object.keys(registry).length, GATEWAY_LIST.data.length);
    // Refused: not known, never thrown.
    assert.equal(await fetchGatewayCaps(gateway.address, "another-token"), undefined);
  } finally {
    await gateway.close();
  }
  for (const [status, body] of [[500, { error: "down" }], [200, "not json"], [200, { data: "no list" }], [404, ""]]) {
    const other = await gatewayStandIn({ answer: () => [status, body] });
    try {
      assert.equal(await fetchGatewayCaps(other.address, "t"), undefined, `${status} ${JSON.stringify(body)}`);
    } finally {
      await other.close();
    }
  }
  // Late: given up on within its wait.
  const late = await gatewayStandIn({ hang: true });
  try {
    const started = Date.now();
    assert.equal(await fetchGatewayCaps(late.address, "t", 200), undefined);
    assert.ok(Date.now() - started < 2_000, "given up on in time");
  } finally {
    await late.close();
  }
  // Nothing listening.
  assert.equal(await fetchGatewayCaps("http://127.0.0.1:1", "t", 1_000), undefined);
});

test("a model named __proto__ or constructor is only a model: nothing else is changed by it", async () => {
  const list = {
    object: "list",
    data: [
      { id: "__proto__", context_window: 12_345, supports_reasoning: false, polluted: true },
      { id: "constructor", context_window: 54_321, max_output_tokens: 4_096 },
      { id: "plain", context_window: 64_000 },
    ],
  };
  // Sent as it is written: `__proto__` an own key of the JSON, as `JSON.parse` reads it.
  const gateway = await gatewayStandIn({ answer: () => [200, JSON.stringify(list)] });
  try {
    const registry = await fetchGatewayCaps(gateway.address, "t");
    assert.equal(Object.getPrototypeOf(registry), null);
    assert.deepEqual(Object.keys(registry).sort(), ["__proto__", "constructor", "plain"]);
    assert.equal({}.contextWindow, undefined, "Object.prototype untouched");
    assert.equal(Object.prototype.contextWindow, undefined);
    assert.deepEqual(modelCaps("__proto__", registry), { reasoning: false, input: ["text", "image"], contextWindow: 12_345, maxTokens: 6_172 });
    assert.deepEqual(modelCaps("constructor", registry), { reasoning: true, input: ["text", "image"], contextWindow: 54_321, maxTokens: 4_096 });
    assert.equal(modelCaps("PLAIN", registry).contextWindow, 64_000, "found by its id in any case");
    // A model the gateway did not list is the defaults, never something inherited.
    assert.deepEqual(modelCaps("toString", registry), modelCaps("never-listed", {}));
    assert.deepEqual(modelCaps("hasOwnProperty", registry), modelCaps("never-listed", {}));
  } finally {
    await gateway.close();
  }
});

test("loaded by Pi: the gateway's list and the tool server's session are asked at once, neither waiting on the other", async () => {
  // The tool server answers `initialize` only once the gateway has been asked, and the gateway answers only once the
  // tool server has been asked `initialize`: only asked side by side do both answer within their waits.
  let gatewayAsked;
  const asked = new Promise((resolve) => (gatewayAsked = resolve));
  let initializeSeen;
  const initializing = new Promise((resolve) => (initializeSeen = resolve));
  const gateway = createHttpServer(async (request, response) => {
    gatewayAsked();
    await initializing;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(GATEWAY_LIST));
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const sockets = new Set();
  const tools = createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding("utf8");
    let buffer = "";
    let keyed = false;
    socket.on("data", async (chunk) => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const message = JSON.parse(buffer.slice(0, at));
        buffer = buffer.slice(at + 1);
        if (!keyed) {
          keyed = true;
          continue;
        }
        if (message.id === undefined) continue;
        let result;
        if (message.method === "initialize") {
          initializeSeen();
          await asked;
          result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "stand-in" } };
        } else if (message.method === "tools/list") result = { tools: THREAD_TOOLS.map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } })) };
        if (result !== undefined) socket.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\n");
      }
    });
  });
  await new Promise((resolve) => tools.listen(0, "127.0.0.1", resolve));
  const saved = { ...process.env };
  try {
    for (const key of Object.keys(process.env)) if (key.startsWith("PILL_") || key.startsWith("ZERON_PI_MCP")) delete process.env[key];
    Object.assign(process.env, {
      PILL_MODELS_AT: `http://127.0.0.1:${gateway.address().port}/`,
      PILL_MODEL_KEY: "pill-thread-token",
      PILL_MODEL: "claude-opus-5-5",
      PILL_MODEL_FORMAT: "messages",
      PILL_TOOLS_AT: `127.0.0.1:${tools.address().port}`,
      PILL_TOOLS_KEY: "tk_thread",
    });
    const pi = fakePi();
    const began = Date.now();
    await pill(pi, 1_500);
    assert.ok(Date.now() - began < 1_500, "neither waited out");
    // The gateway's word reached the provider, and the tools were registered.
    assert.deepEqual(pi.providers[PROVIDER].models.map((m) => [m.id, m.contextWindow, m.maxTokens]), [["claude-opus-5-5", 1_000_000, 64_000]]);
    assert.deepEqual(Object.keys(pi.tools).sort(), [...THREAD_TOOLS].sort());
    pi.handlers.session_shutdown?.();
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    for (const socket of sockets) socket.destroy();
    gateway.closeAllConnections?.();
    await new Promise((resolve) => gateway.close(resolve));
    await new Promise((resolve) => tools.close(resolve));
  }
});

test("loaded by Pi: a gateway that never answers holds neither the tools nor the provider past its wait", async () => {
  const late = await gatewayStandIn({ hang: true });
  const server = await toolServer();
  const saved = { ...process.env };
  try {
    for (const key of Object.keys(process.env)) if (key.startsWith("PILL_") || key.startsWith("ZERON_PI_MCP")) delete process.env[key];
    Object.assign(process.env, { PILL_MODELS_AT: late.address, PILL_MODEL_KEY: "pill-thread-token", PILL_MODEL: "lab-x", PILL_TOOLS_AT: server.at, PILL_TOOLS_KEY: "tk_thread" });
    const pi = fakePi();
    let initializedAt;
    const watching = until(() => server.seen.calls.find((c) => c.method === "initialize")).then(() => (initializedAt = Date.now()));
    const began = Date.now();
    await pill(pi, 400);
    await watching;
    assert.ok(initializedAt - began < 300, `the tool server was asked at once, not after the gateway's wait (${initializedAt - began} ms)`);
    assert.ok(Date.now() - began < 2_000);
    assert.deepEqual(pi.providers[PROVIDER].models.map((m) => [m.id, m.reasoning, m.input.join("+"), m.contextWindow, m.maxTokens]), [["lab-x", false, "text", 200_000, 32_000]], "not known: never more than it may take");
    assert.deepEqual(Object.keys(pi.tools).sort(), [...THREAD_TOOLS].sort());
    pi.handlers.session_shutdown?.();
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await server.close();
    await late.close();
  }
});

test("loaded by Pi: the gateway's word on each model before the provider is registered; a gateway that is not there leaves the fallback", async () => {
  const gateway = await gatewayStandIn({ answer: () => [200, GATEWAY_LIST] });
  const saved = { ...process.env };
  try {
    for (const key of Object.keys(process.env)) if (key.startsWith("PILL_") || key.startsWith("ZERON_PI_MCP") || key === "PI_CODING_AGENT_DIR") delete process.env[key];
    Object.assign(process.env, { PILL_MODELS_AT: gateway.address, PILL_MODEL_KEY: "pill-thread-token", PILL_MODEL: "claude-opus-5-5", PILL_API_MODELS: "old-chat,never-listed", PILL_MODEL_FORMAT: "messages" });
    const pi = fakePi();
    await pill(pi);
    assert.equal(gateway.seen.length, 1);
    assert.equal(gateway.seen[0].authorization, "Bearer pill-thread-token");
    const models = pi.providers[PROVIDER].models;
    assert.deepEqual(models.map((m) => [m.id, m.reasoning, m.contextWindow, m.maxTokens, m.input.join("+")]), [
      ["claude-opus-5-5", true, 1_000_000, 64_000, "text+image"],
      ["old-chat", false, 16_000, 8_000, "text"],
      ["never-listed", true, 200_000, 32_000, "text+image"],
    ]);
    assert.equal(pi.providers[PROVIDER].apiKey, "$PILL_MODEL_KEY");

    // The gateway gone and nothing kept: the provider still, never more than a model may take.
    process.env.PILL_MODELS_AT = "http://127.0.0.1:1";
    const lone = fakePi();
    await pill(lone, 500);
    assert.deepEqual(lone.providers[PROVIDER].models.map((m) => [m.id, m.reasoning, m.input.join("+"), m.contextWindow, m.maxTokens]), [
      ["claude-opus-5-5", false, "text", 200_000, 32_000],
      ["old-chat", false, "text", 200_000, 32_000],
      ["never-listed", false, "text", 200_000, 32_000],
    ]);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await gateway.close();
  }
});

test("loaded by Pi: the gateway's answer is kept in Pi's folder, and the next start the gateway is late takes it", async () => {
  const gateway = await gatewayStandIn({ answer: () => [200, GATEWAY_LIST] });
  const home = mkdtempSync(join(tmpdir(), "pill-agent-"));
  const saved = { ...process.env };
  try {
    for (const key of Object.keys(process.env)) if (key.startsWith("PILL_") || key.startsWith("ZERON_PI_MCP") || key === "PI_CODING_AGENT_DIR") delete process.env[key];
    Object.assign(process.env, { PILL_MODELS_AT: gateway.address, PILL_MODEL_KEY: "pill-thread-token", PILL_MODEL: "claude-opus-5-5", PILL_API_MODELS: "old-chat", PI_CODING_AGENT_DIR: home });
    await pill(fakePi());
    assert.ok(!readFileSync(join(home, CAPS_CACHE_FILE), "utf8").includes("pill-thread-token"), "never the token");
    await gateway.close();
    const next = fakePi();
    await pill(next, 500);
    assert.deepEqual(next.providers[PROVIDER].models.map((m) => [m.id, m.reasoning, m.input.join("+"), m.contextWindow]), [
      ["claude-opus-5-5", true, "text+image", 1_000_000],
      ["old-chat", false, "text", 16_000],
    ]);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await gateway.close().catch(() => {});
    rmSync(home, { recursive: true, force: true });
  }
});

test("loaded by Pi: a provider Pi refuses closes the tool server's connection, and the refusal is Pi's to see", async () => {
  const server = await toolServer();
  // The gateway answers once the tool server has the thread's key: the connection is open when Pi refuses.
  const gateway = createHttpServer(async (_request, response) => {
    await until(() => server.seen.keys.length > 0);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(GATEWAY_LIST));
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const saved = { ...process.env };
  try {
    for (const key of Object.keys(process.env)) if (key.startsWith("PILL_") || key.startsWith("ZERON_PI_MCP")) delete process.env[key];
    Object.assign(process.env, {
      PILL_MODELS_AT: `http://127.0.0.1:${gateway.address().port}/`,
      PILL_MODEL_KEY: "pill-thread-token",
      PILL_MODEL: "lab-x",
      PILL_TOOLS_AT: server.at,
      PILL_TOOLS_KEY: "tk_thread",
    });
    const pi = fakePi();
    pi.registerProvider = () => {
      throw new Error("no such API");
    };
    await assert.rejects(pill(pi, 2_000), /no such API/);
    assert.deepEqual(server.seen.keys, ["tk_thread"], "the tool server was reached");
    // Closed from Pi's side: the stand-in has no connection left.
    await until(() => server.open() === 0);
    assert.deepEqual(Object.keys(pi.tools), [], "no tools for a start that failed");
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    gateway.closeAllConnections?.();
    await new Promise((resolve) => gateway.close(resolve));
    await server.close();
  }
});

test("loaded by Pi: a format it does not speak fails the start, says why, and closes the tool server's connection", async () => {
  const server = await toolServer();
  const saved = { ...process.env };
  const written = [];
  const write = process.stderr.write;
  try {
    for (const key of Object.keys(process.env)) if (key.startsWith("PILL_") || key.startsWith("ZERON_PI_MCP")) delete process.env[key];
    Object.assign(process.env, {
      // Nothing listens here: the caps fall back at once, and the format is what fails.
      PILL_MODELS_AT: "http://127.0.0.1:9/",
      PILL_MODEL_KEY: "pill-thread-token",
      PILL_MODEL: "lab-x",
      PILL_MODEL_FORMAT: "gemini",
      PILL_TOOLS_AT: server.at,
      PILL_TOOLS_KEY: "tk_thread",
    });
    process.stderr.write = (chunk, ...rest) => {
      written.push(String(chunk));
      return true;
    };
    const pi = fakePi();
    await assert.rejects(pill(pi, 2_000), /"gemini"/);
    process.stderr.write = write;
    assert.deepEqual(pi.providers, {}, "no provider registered in another format");
    assert.ok(written.some((line) => line.includes('"gemini"') && line.includes("PILL_MODEL_FORMAT")), written.join(""));
    await until(() => server.open() === 0);
    assert.deepEqual(Object.keys(pi.tools), [], "no tools for a start that failed");
  } finally {
    process.stderr.write = write;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await server.close();
  }
});

test("a call Pi aborts is cancelled at the tool server, by its request id, and its answer is no longer waited for", async () => {
  const server = await toolServer({ answer: (params) => (params.arguments.title === "Never answered" ? undefined : { content: [{ type: "text", text: "done" }] }) });
  const pi = fakePi();
  const line = new ToolLine(server.at, "tk_thread");
  try {
    await registerThreadTools(pi, line);
    const aborting = new AbortController();
    const pending = pi.tools.thread_create.execute("call_3", { title: "Never answered" }, aborting.signal);
    const sent = await until(() => server.seen.calls.find((c) => c.method === "tools/call"));
    aborting.abort();
    await assert.rejects(pending, /cancelled/);
    const cancel = await until(() => server.seen.calls.find((c) => c.method === "notifications/cancelled"));
    assert.deepEqual(cancel.params, { requestId: sent.id, reason: "aborted" });
    assert.equal(cancel.id, undefined, "a notice, with no id");
    // Aborted again, or after the call has ended: nothing more is said.
    aborting.abort();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(server.seen.calls.filter((c) => c.method === "notifications/cancelled").length, 1);
    const done = new AbortController();
    await pi.tools.thread_create.execute("call_4", { title: "Answered" }, done.signal);
    done.abort();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(server.seen.calls.filter((c) => c.method === "notifications/cancelled").length, 1, "an answered call is never cancelled");
  } finally {
    line.close();
    await server.close();
  }
});

/** Polls `look` until it gives something, within two seconds. */
async function until(look) {
  for (let i = 0; i < 200; i++) {
    const found = look();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("never came");
}

test("a tool server that takes the connection and never answers holds Pi's start a few seconds at most", async () => {
  const server = await toolServer({ silent: true });
  const line = new ToolLine(server.at, "tk_thread");
  try {
    const began = Date.now();
    await assert.rejects(registerThreadTools(fakePi(), line, 150), /did not answer initialize within 150 ms/);
    assert.ok(Date.now() - began < 2_000, "given up on, not waited for");
    assert.deepEqual(server.seen.keys, ["tk_thread"]);
  } finally {
    line.close();
    await server.close();
  }
  // Loaded by Pi: the provider is there, the tools are not, and the extension's setup ends.
  const silent = await toolServer({ silent: true });
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { PILL_MODELS_AT: "http://127.0.0.1:4000", PILL_MODEL_KEY: "pill-thread-token", PILL_MODEL: "lyber-large", PILL_TOOLS_AT: silent.at, PILL_TOOLS_KEY: "tk_thread" });
    const pi = fakePi();
    const began = Date.now();
    await pill(pi, 150);
    assert.ok(Date.now() - began < 2_000);
    assert.ok(pi.providers[PROVIDER]);
    assert.deepEqual(Object.keys(pi.tools), []);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await silent.close();
  }
});

test("when the server says its tools changed, the thread tools are listed again: changed ones registered anew, gone ones put away, returning ones back", async () => {
  const server = await toolServer({ tools: ["thread_create", "thread_send"] });
  const saved = { ...process.env };
  const settled = async (check) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(check());
  };
  try {
    Object.assign(process.env, { PILL_TOOLS_AT: server.at, PILL_TOOLS_KEY: "tk_thread" });
    const pi = fakePi();
    await pill(pi);
    assert.deepEqual(Object.keys(pi.tools).sort(), ["thread_create", "thread_send"]);
    assert.ok(server.seen.calls.some((c) => c.method === "notifications/initialized" && c.id === undefined), "the session is opened as MCP says");

    // A peer to ask comes, and the hub words its tools anew.
    server.change(["thread_create", "thread_send", "thread_ask_peer"], (name) => `${name}, now`);
    await settled(() => "thread_ask_peer" in pi.tools);
    assert.equal(pi.tools.thread_create.description, "thread_create, now");
    assert.deepEqual(pi.active.sort(), ["thread_ask_peer", "thread_create", "thread_send"]);

    // It goes: the tool is no longer offered to the model.
    server.change(["thread_create", "thread_send"]);
    await settled(() => !pi.active.includes("thread_ask_peer"));
    assert.deepEqual(pi.active.sort(), ["thread_create", "thread_send"]);

    // And comes back.
    server.change(["thread_create", "thread_send", "thread_ask_peer"]);
    await settled(() => pi.active.includes("thread_ask_peer"));
    const listings = server.seen.calls.filter((c) => c.method === "tools/list").length;
    assert.equal(listings, 4, "listed once at the start and once for each change");
    const result = await pi.tools.thread_ask_peer.execute("call_3", { title: "x" });
    assert.deepEqual(result.content, [{ type: "text", text: "did thread_ask_peer" }]);
    pi.handlers.session_shutdown?.();
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await server.close();
  }
});

test("a shell command the model gives no timeout runs ten minutes at most; one it gives keeps its own; other tools are left alone", () => {
  assert.equal(BASH_TIMEOUT_S, 600);
  const call = (toolName, input) => ({ type: "tool_call", toolCallId: "c1", toolName, input });

  const bash = call("bash", { command: "npm test" });
  assert.equal(withDefaultTimeout(bash, BASH_TIMEOUT_S), true);
  assert.deepEqual(bash.input, { command: "npm test", timeout: 600 });
  const powershell = call("powershell", { command: "Get-Process" });
  assert.equal(withDefaultTimeout(powershell, BASH_TIMEOUT_S), true);
  assert.equal(powershell.input.timeout, 600);
  // Null is no timeout.
  const nulled = call("bash", { command: "ls", timeout: null });
  withDefaultTimeout(nulled, BASH_TIMEOUT_S);
  assert.equal(nulled.input.timeout, 600);

  // The model's own, longer or shorter, always stands: a long build says so.
  for (const timeout of [3_600, 5]) {
    const own = call("bash", { command: "cargo build", timeout });
    assert.equal(withDefaultTimeout(own, BASH_TIMEOUT_S), false);
    assert.equal(own.input.timeout, timeout);
  }
  // Other tools, and no ceiling at all, change nothing.
  const read = call("read", { path: "a.txt" });
  assert.equal(withDefaultTimeout(read, BASH_TIMEOUT_S), false);
  assert.deepEqual(read.input, { path: "a.txt" });
  const off = call("bash", { command: "sleep 1" });
  assert.equal(withDefaultTimeout(off, undefined), false);
  assert.deepEqual(off.input, { command: "sleep 1" });
  assert.equal(withDefaultTimeout({ toolName: "bash" }, BASH_TIMEOUT_S), false, "a call with no input is not made up");
});

test("the ceiling comes from PILL_PI_BASH_TIMEOUT_S: seconds, or any zero/off/none for none; anything else is the default", () => {
  assert.equal(bashTimeoutSeconds({}), BASH_TIMEOUT_S);
  assert.equal(bashTimeoutSeconds({ PILL_PI_BASH_TIMEOUT_S: " 1800 " }), 1_800);
  assert.equal(bashTimeoutSeconds({ PILL_PI_BASH_TIMEOUT_S: "90.5" }), 90.5);
  for (const none of ["0", "0.0", "00", "-0", "0e3", "off", "OFF", "none"]) assert.equal(bashTimeoutSeconds({ PILL_PI_BASH_TIMEOUT_S: none }), undefined, none);
  for (const bad of ["", "  ", "-5", "ten", "Infinity", "NaN"]) assert.equal(bashTimeoutSeconds({ PILL_PI_BASH_TIMEOUT_S: bad }), BASH_TIMEOUT_S, bad);
});

test("the ceiling is held to what Pi's shell takes: never past 2147483 s (Pi refuses more), never under 1 s", () => {
  assert.deepEqual([...SHELL_TIMEOUT_RANGE_S], [1, 2_147_483]);
  assert.equal(bashTimeoutSeconds({ PILL_PI_BASH_TIMEOUT_S: "99999999" }), 2_147_483, "practically none, not every call refused");
  assert.equal(bashTimeoutSeconds({ PILL_PI_BASH_TIMEOUT_S: "2147483" }), 2_147_483);
  assert.equal(bashTimeoutSeconds({ PILL_PI_BASH_TIMEOUT_S: "2147484" }), 2_147_483);
  assert.equal(bashTimeoutSeconds({ PILL_PI_BASH_TIMEOUT_S: "0.0001" }), 1, "never every command ended at once");
  assert.equal(bashTimeoutSeconds({ PILL_PI_BASH_TIMEOUT_S: "1" }), 1);
});

test("the model is told the ceiling once in its system prompt, wherever a shell tool is offered", () => {
  const note = shellTimeoutNote(600);
  assert.match(note, /600s/);
  assert.match(note, /timeout/);
  // Pi offers bash when no tools are named; under a custom prompt the addendum is still kept.
  const bare = { selectedTools: [], appendSystemPrompt: "" };
  assert.equal(withShellTimeoutNote(bare, 600), true);
  assert.equal(bare.appendSystemPrompt, note);
  // Once: a second run's options, already holding it, are left as they are.
  assert.equal(withShellTimeoutNote(bare, 600), false);
  assert.equal(bare.appendSystemPrompt, note);
  // After what the member's own configuration appends.
  const theirs = { selectedTools: ["read", "bash"], appendSystemPrompt: "Their own words." };
  withShellTimeoutNote(theirs, 120);
  assert.equal(theirs.appendSystemPrompt, `Their own words.\n\n${shellTimeoutNote(120)}`);
  const powershell = { selectedTools: ["powershell"] };
  assert.equal(withShellTimeoutNote(powershell, 600), true);
  // No shell tool, or no options: nothing said.
  const noShell = { selectedTools: ["read", "edit"], appendSystemPrompt: "" };
  assert.equal(withShellTimeoutNote(noShell, 600), false);
  assert.equal(noShell.appendSystemPrompt, "");
  assert.equal(withShellTimeoutNote(undefined, 600), false);
});

test("loaded by Pi: every shell call with no timeout of its own gets the ceiling, even where the run has no gateway or tool server", async () => {
  const saved = { ...process.env };
  try {
    for (const key of ["PILL_MODELS_AT", "PILL_MODEL_KEY", "PILL_TOOLS_AT", "PILL_TOOLS_KEY", "PILL_PI_BASH_TIMEOUT_S"]) delete process.env[key];
    const pi = fakePi();
    await pill(pi);
    assert.equal(typeof pi.handlers.tool_call, "function", "the guard is there before anything that may return early");
    const hung = { type: "tool_call", toolCallId: "c1", toolName: "bash", input: { command: "read answer" } };
    assert.equal(await pi.handlers.tool_call(hung, {}), undefined, "never blocks the call");
    assert.equal(hung.input.timeout, BASH_TIMEOUT_S);
    const own = { type: "tool_call", toolCallId: "c2", toolName: "bash", input: { command: "make all", timeout: 2_400 } };
    await pi.handlers.tool_call(own, {});
    assert.equal(own.input.timeout, 2_400);
    const start = { type: "before_agent_start", messageType: "user", prompt: "hi", systemPromptOptions: { cwd: "/w", selectedTools: ["bash"], appendSystemPrompt: "" } };
    assert.equal(await pi.handlers.before_agent_start(start, {}), undefined, "never replaces the whole prompt");
    assert.equal(start.systemPromptOptions.appendSystemPrompt, shellTimeoutNote(BASH_TIMEOUT_S));

    process.env.PILL_PI_BASH_TIMEOUT_S = "120";
    const shorter = fakePi();
    await pill(shorter);
    const call = { type: "tool_call", toolCallId: "c3", toolName: "bash", input: { command: "sleep 9999" } };
    await shorter.handlers.tool_call(call, {});
    assert.equal(call.input.timeout, 120);

    process.env.PILL_PI_BASH_TIMEOUT_S = "off";
    const unbounded = fakePi();
    await pill(unbounded);
    assert.equal(unbounded.handlers.tool_call, undefined, "turned off: Pi's own behaviour");
    assert.equal(unbounded.handlers.before_agent_start, undefined, "and nothing said of a ceiling");
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});
