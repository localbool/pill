// pill for Pi: shipped with pill and written into Pi's own folder on each node
// (`agent/extensions/pill.ts` in the harness's home). A copy you change keeps
// your changes only once you take out the `pill-extension` line below. The node
// writes this file as it is: none of the names it fills elsewhere (home, token,
// model and the rest, in braces) is filled in here.
// pill-extension: 2
//
// Two things, both from what the node puts in the run's environment, never
// from a file: a thread's token is its own.
//
// - The `pill` provider: the hub's gateway (`PILL_MODELS_AT`), with the
//   thread's token as its key (`PILL_MODEL_KEY`), serving the thread's model
//   (`PILL_MODEL`) and the other models of the provider the harness runs on
//   (`PILL_API_MODELS`, which the hub keeps to models served in the run's own
//   format: all of them go out in it), in the format the gateway serves them
//   (`PILL_MODEL_FORMAT`: `messages`, `responses` or `chat`; any other stops
//   Pi at its start, said, rather than send every request in the wrong one).
//   What each can take (its context, its longest answer, whether it reasons,
//   whether it reads images) is what the gateway's `GET /v1/models` says of
//   it, asked once as Pi starts;
//   where it says nothing of a model, what most models of today take:
//   thinking, images, a 200K context, 32K answers. Where it does not answer
//   (late, refused, unreachable), the list it gave last time, kept in Pi's
//   folder (`pill-caps.json`: what each model takes, never a token); with
//   none kept, text alone and no thinking, never more than a model may take.
// - The hub's thread tools, `thread_create`, `thread_send`, `thread_steer` and
//   `thread_ask_peer`, called through the node's own tool server
//   (`PILL_TOOLS_AT`, `PILL_TOOLS_KEY`): the same tools, descriptions and
//   input shapes the hub offers the thread, and the hub's answer as the result,
//   listed again whenever the server says its tools changed. Pi waits for them
//   a few seconds at most before it starts: a server that does not answer
//   leaves the thread without them, never without its run. Where the engine
//   already bridges that server into Pi (every tool of the hub's, as
//   `pill_…`), they are not given twice.
//
// And one guard: a shell command (`bash`, `powershell`) the model gives no
// `timeout` runs at most `BASH_TIMEOUT_S` seconds (`PILL_PI_BASH_TIMEOUT_S`
// to change it, `0` or `off` for none), where Pi itself would wait on it for
// ever, and the model is told so once in its system prompt. One that hangs
// would otherwise hold the whole turn: Pi reads nothing sent to it until the
// command returns.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The provider every pill model is reached through. */
export const PROVIDER = "pill";
/** The thread tools this extension gives Pi, by the names the hub offers them under. */
export const THREAD_TOOLS = ["thread_create", "thread_send", "thread_steer", "thread_ask_peer"] as const;
/** Labels a person reads for each. */
const LABELS: Record<string, string> = {
  thread_create: "Start a thread",
  thread_send: "Send to a thread",
  thread_steer: "Steer a thread",
  thread_ask_peer: "Ask a thread",
};

type Env = Record<string, string | undefined>;

/** The ids in a comma-separated list: trimmed, none blank, none twice, in order. */
export function modelIds(list: string | undefined, first?: string): string[] {
  const out: string[] = [];
  for (const id of [first ?? "", ...(list ?? "").split(",")].map((s) => s.trim())) {
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** The gateway formats this extension speaks (`PILL_MODEL_FORMAT`), each with the other names the node may give it. */
export const MODEL_FORMATS = ["messages", "anthropic", "responses", "openai", "chat", "chat_completions"] as const;

/**
 * Pi's API and base URL for a gateway format: the Messages API at the gateway itself, the Responses API and chat
 * completions (a model served in them alone, as a pill-router may route one) under `/v1`. No format at all is the
 * Messages API, as the node gives where the hub names none. A format this copy does not speak throws: sent in
 * another one, every request would be refused as a model no account serves, and say nothing of why.
 */
export function apiFor(format: string | undefined, address: string): { api: string; baseUrl: string } {
  const base = address.replace(/\/+$/, "");
  const wanted = (format ?? "").trim().toLowerCase();
  if (wanted === "" || wanted === "messages" || wanted === "anthropic") {
    return { api: "anthropic-messages", baseUrl: base };
  }
  if (wanted === "responses" || wanted === "openai") {
    return { api: "openai-responses", baseUrl: `${base}/v1` };
  }
  if (wanted === "chat" || wanted === "chat_completions") {
    return { api: "openai-completions", baseUrl: `${base}/v1` };
  }
  throw new Error(
    `pill: the gateway serves this thread's model as "${format?.trim()}" (PILL_MODEL_FORMAT), which this copy of pill's Pi extension does not speak (it speaks ${MODEL_FORMATS.join(", ")}). ` +
      "Either bring agent/extensions/pill.ts up to date (put back its `// pill-extension:` line for pill's own, or add the format to your copy), " +
      "or run Pi on a model served over Messages, Responses or chat completions.",
  );
}

/** What a model can take, as Pi is told it. */
export interface ModelCaps {
  reasoning: boolean;
  input: ("text" | "image")[];
  contextWindow: number;
  maxTokens: number;
}

/**
 * A medium beside text and images a model may take natively, as the gateway says it (`input_modalities`). Pi itself
 * is told none of them (its models take text and images alone, `ModelCaps.input`): kept so what the gateway said is
 * not lost, and never more than it said (deny by default).
 */
export type Medium = "pdf" | "audio" | "video";
/** The media, in their order. */
export const MEDIA: readonly Medium[] = ["pdf", "audio", "video"];

/** A medium by any name the gateway or a provider gives it (`document` is a PDF); none for any other word. */
function mediumOf(word: string): Medium | undefined {
  const w = word.trim().toLowerCase();
  if (w === "pdf" || w === "document") return "pdf";
  return w === "audio" || w === "video" ? w : undefined;
}

/** What the gateway said of a model: only what it knows, each part left out where it does not. `media`: the media it
 * said the model takes, left out where none. */
export type PartialModelCaps = Partial<ModelCaps> & { media?: Medium[] };

/**
 * What a model is told it can take where the gateway knows nothing of it: it thinks, reads images, and has the
 * context and answer most models of today have. A model that cannot think or read images is one the gateway says so
 * of; one it knows nothing of is never cut short of either.
 */
export const DEFAULT_CAPS: ModelCaps = { reasoning: true, input: ["text", "image"], contextWindow: 200_000, maxTokens: 32_000 };
/** The same as `DEFAULT_CAPS`: the name it had when pill guessed by family. */
export const UNKNOWN_CAPS: ModelCaps = DEFAULT_CAPS;
/**
 * What a model is told it can take where the gateway could not be asked at all (late, refused, unreachable) and no
 * earlier answer is kept: text alone and no thinking. A model told it thinks or reads images that cannot is refused
 * by its provider on every request; one told it cannot only does less until the gateway answers again.
 */
export const FALLBACK_CAPS: ModelCaps = { reasoning: false, input: ["text"], contextWindow: 200_000, maxTokens: 32_000 };

/** How long Pi waits for the gateway's list of models before it starts without it. */
export const CAPS_WAIT_MS = 3_000;
/** The file in Pi's folder the gateway's last answer is kept in. */
export const CAPS_CACHE_FILE = "pill-caps.json";
/** How long a kept answer is used for, at most. */
export const CAPS_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000;
/** The most gateways whose answers are kept. */
const CAPS_CACHE_GATEWAYS = 8;

/** A whole number of tokens above nothing, or nothing. */
function tokens(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** What one entry of the gateway's `GET /v1/models` says the model can take: only what it says. */
export function parseModelCapsEntry(entry: unknown): PartialModelCaps {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return {};
  const e = entry as Record<string, unknown>;
  const first = (...keys: string[]) => keys.map((k) => tokens(e[k])).find((n) => n !== undefined);
  const out: PartialModelCaps = {};
  const contextWindow = first("context_window", "contextWindow", "max_input_tokens", "context_length");
  if (contextWindow !== undefined) out.contextWindow = contextWindow;
  const maxTokens = first("max_output_tokens", "maxTokens", "max_tokens", "max_completion_tokens");
  if (maxTokens !== undefined) out.maxTokens = maxTokens;
  const reasoning = [e.supports_reasoning, e.reasoning].find((v) => typeof v === "boolean");
  if (typeof reasoning === "boolean") out.reasoning = reasoning;
  const modalities = [e.input_modalities, e.input].find((v) => Array.isArray(v) && v.length > 0 && v.every((m) => typeof m === "string")) as string[] | undefined;
  if (modalities) out.input = modalities.some((m) => m.toLowerCase() === "image") ? ["text", "image"] : ["text"];
  else if (typeof e.supports_vision === "boolean") out.input = e.supports_vision ? ["text", "image"] : ["text"];
  // Its media as the list says them, or as a kept answer kept them (`media`).
  const kept = Array.isArray(e.media) ? e.media.filter((m): m is string => typeof m === "string") : [];
  const said = [...(modalities ?? []), ...kept].map(mediumOf);
  const media = MEDIA.filter((m) => said.includes(m));
  if (media.length) out.media = media;
  return out;
}

/**
 * What the gateway says each model it serves the thread can take, by the model's id, from its `GET /v1/models` with
 * the thread's token. Within `waitMs`; a gateway that does not answer, refuses or answers something else gives
 * `undefined` (never thrown): what it would have said is not known, and Pi starts with what was kept from its last
 * answer, else `FALLBACK_CAPS`. Kept in an object of no prototype, so a model named `__proto__` or `constructor` is
 * only a model.
 */
export async function fetchGatewayCaps(address: string, token: string, waitMs = CAPS_WAIT_MS): Promise<Record<string, PartialModelCaps> | undefined> {
  const out: Record<string, PartialModelCaps> = Object.create(null);
  try {
    const response = await fetch(`${address.replace(/\/+$/, "")}/v1/models`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(waitMs),
    });
    if (!response.ok) return undefined;
    const list = (await response.json()) as any;
    if (!Array.isArray(list?.data)) return undefined;
    for (const entry of list.data) {
      if (typeof entry?.id !== "string" || !entry.id.trim()) continue;
      out[entry.id] = parseModelCapsEntry(entry);
    }
  } catch {
    // Late, unreachable or not JSON: not known.
    return undefined;
  }
  return out;
}

/** A gateway's address as its kept answer is found by. */
function cacheKey(address: string): string {
  return address.trim().replace(/\/+$/, "").toLowerCase();
}

/** The kept answers in Pi's folder `dir`, or none where there are none or they cannot be read. */
function readCacheFile(dir: string): Record<string, { at: number; models: Record<string, unknown> }> {
  try {
    const kept = JSON.parse(readFileSync(join(dir, CAPS_CACHE_FILE), "utf8"));
    const gateways = kept?.gateways;
    return gateways && typeof gateways === "object" && !Array.isArray(gateways) ? gateways : {};
  } catch {
    return {};
  }
}

/**
 * Keeps what the gateway at `address` said in Pi's folder `dir`, for a start when it does not answer. Only what each
 * model takes, never the token. Written whole and moved into place, so a Pi starting beside it never reads half of
 * it; a folder that cannot be written keeps nothing, never thrown.
 */
export function writeCachedCaps(dir: string, address: string, registry: Record<string, PartialModelCaps>, now = Date.now()): void {
  const tmp = join(dir, `${CAPS_CACHE_FILE}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
  try {
    const gateways = readCacheFile(dir);
    // Of no prototype, so a model named `__proto__` is kept as only a model.
    const models: Record<string, PartialModelCaps> = Object.create(null);
    for (const id of Object.keys(registry)) models[id] = registry[id];
    const kept: Record<string, { at: number; models: Record<string, unknown> }> = Object.create(null);
    kept[cacheKey(address)] = { at: now, models };
    // The newest others beside it, up to the most kept.
    const others = Object.entries(gateways)
      .filter(([key, entry]) => key !== cacheKey(address) && typeof entry?.at === "number")
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, CAPS_CACHE_GATEWAYS - 1);
    for (const [key, entry] of others) kept[key] = entry;
    mkdirSync(dir, { recursive: true });
    writeFileSync(tmp, JSON.stringify({ version: 1, gateways: kept }), { mode: 0o600 });
    renameSync(tmp, join(dir, CAPS_CACHE_FILE));
  } catch {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Nothing to clear.
    }
  }
}

/**
 * What the gateway at `address` said last, kept in Pi's folder `dir` within `CAPS_CACHE_MAX_AGE_MS`, each entry read
 * again as an entry of the gateway's list is (what is not a count or a flag is no word at all); else `undefined`.
 */
export function readCachedCaps(dir: string, address: string, now = Date.now()): Record<string, PartialModelCaps> | undefined {
  const gateways = readCacheFile(dir);
  const key = cacheKey(address);
  const entry = Object.prototype.hasOwnProperty.call(gateways, key) ? gateways[key] : undefined;
  if (!entry || typeof entry.at !== "number" || !entry.models || typeof entry.models !== "object" || Array.isArray(entry.models)) return undefined;
  if (now - entry.at > CAPS_CACHE_MAX_AGE_MS || entry.at > now + 60_000) return undefined;
  const out: Record<string, PartialModelCaps> = Object.create(null);
  for (const id of Object.keys(entry.models)) {
    if (!id.trim()) continue;
    out[id] = parseModelCapsEntry(entry.models[id]);
  }
  return out;
}

/**
 * What the gateway said of its models, and whether it said it now (`live`) or the registry is what was kept from an
 * earlier answer. A kept answer may be from another thread's start (Pi's folder is the node's) or weeks old, so a
 * model it does not list is not one the gateway said nothing of: it takes `FALLBACK_CAPS`, never `DEFAULT_CAPS`.
 */
export interface GatewayCaps {
  registry: Record<string, PartialModelCaps>;
  live: boolean;
}

/**
 * What the gateway says of its models now (`fetchGatewayCaps`, `live`), kept in Pi's folder `dir` for the next start;
 * where it cannot be asked, what was kept from its last answer (not `live`); else `undefined`, and each model takes
 * `FALLBACK_CAPS`. Which of the three is said on stderr, so a model told less than it takes is seen for why.
 */
export async function gatewayCaps(address: string, token: string, dir: string | undefined, waitMs = CAPS_WAIT_MS): Promise<GatewayCaps | undefined> {
  const fresh = await fetchGatewayCaps(address, token, waitMs).catch(() => undefined);
  if (fresh) {
    if (dir) writeCachedCaps(dir, address, fresh);
    return { registry: fresh, live: true };
  }
  const kept = dir ? readCachedCaps(dir, address) : undefined;
  process.stderr.write(
    kept
      ? "pill: the gateway's list of models could not be read as Pi started; each model it listed last time takes what it said then, any other text alone and no thinking\n"
      : "pill: the gateway's list of models could not be read as Pi started; each model is told text alone and no thinking for this run\n",
  );
  return kept ? { registry: kept, live: false } : undefined;
}

/**
 * What the model of this id can take: what the gateway said of it (`registry`), the rest from `DEFAULT_CAPS`. With no
 * `registry` at all (the gateway could not be asked and nothing was kept), `FALLBACK_CAPS`: never more than it may take.
 * A registry that is not `live` (kept from an earlier answer) that does not list the model gives `FALLBACK_CAPS` too:
 * what the gateway would say of it now is not known.
 */
export function modelCaps(id: string, registry?: Record<string, PartialModelCaps>, live = true): ModelCaps {
  if (!registry) return { ...FALLBACK_CAPS, input: [...FALLBACK_CAPS.input] };
  let found: PartialModelCaps | undefined = Object.prototype.hasOwnProperty.call(registry, id) ? registry[id] : undefined;
  if (!found) {
    const lower = id.trim().toLowerCase();
    const key = Object.keys(registry).find((k) => k.trim().toLowerCase() === lower);
    if (key !== undefined) found = registry[key];
  }
  if (!found && !live) return { ...FALLBACK_CAPS, input: [...FALLBACK_CAPS.input] };
  const contextWindow = found?.contextWindow ?? DEFAULT_CAPS.contextWindow;
  let maxTokens: number;
  if (found?.maxTokens !== undefined) maxTokens = Math.min(found.maxTokens, contextWindow);
  // A small window: half of it for the answer at most, never past the default.
  else if (contextWindow < DEFAULT_CAPS.maxTokens * 2) maxTokens = Math.min(DEFAULT_CAPS.maxTokens, Math.max(1_024, Math.floor(contextWindow / 2)));
  else maxTokens = DEFAULT_CAPS.maxTokens;
  const reasoning = found?.reasoning ?? DEFAULT_CAPS.reasoning;
  const input = found?.input ? [...found.input] : [...DEFAULT_CAPS.input];
  return { reasoning, input, contextWindow, maxTokens };
}

/** What Pi is told of how a Claude model thinks: the parts of its `compat`, and of its `thinkingLevelMap`, that say so. */
export interface ClaudeThinking {
  compat: { forceAdaptiveThinking: true; supportsTemperature?: false };
  thinkingLevelMap: Partial<Record<"off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max", string | null>>;
}

/** The families of Claude models whose thinking is known by their version. */
const CLAUDE_LINES = ["opus", "sonnet", "haiku", "fable", "mythos"];

/**
 * The version an id that says `latest` in place of one is read as (`~anthropic/claude-opus-latest`): such a name moves
 * on to each new model, and every one of these since 4.7 refuses a budget of tokens.
 */
const CLAUDE_LATEST: [number, number] = [5, 6];

/**
 * The family and version in a Claude model's id, however its provider writes it: `claude-opus-5-6`,
 * `anthropic/claude-opus-5.6:thinking`, `us.anthropic.claude-opus-5-5-v1:0`, `claude-opus-5-5@20261001`,
 * `claude-opus-5-6[1m]`, `claude-3-5-sonnet-20241022`. A date is no version, nor is Bedrock's `v1`. An Opus, Sonnet or
 * Haiku that is `latest` and has no version of its own is `CLAUDE_LATEST`. Nothing for an id that is not a Claude
 * model's own, one that only has the name inside it (`qwen-claude-4.7-opus-distill`) included. The gateway reads
 * names the same way (`format/messages.rs`, `Claude::of`): change both.
 */
export function parseClaude(id: string): { family?: string; version?: [number, number] } | undefined {
  const name = /(?:^|[/.:~])claude[-_.]([^/:@[]*)/.exec(id.trim().toLowerCase())?.[1];
  if (name === undefined) return undefined;
  const words = name.split(/[^a-z0-9]+/);
  const family = words.find((word) => CLAUDE_LINES.includes(word));
  const at = words.findIndex((word) => /^\d{1,2}$/.test(word));
  if (at < 0) {
    const latest = words.includes("latest") && (family === "opus" || family === "sonnet" || family === "haiku");
    return { family, version: latest ? CLAUDE_LATEST : undefined };
  }
  const minor = words[at + 1] ?? "";
  return { family, version: [Number(words[at]), /^\d{1,2}$/.test(minor) ? Number(minor) : 0] };
}

/**
 * How the Claude model of this id is asked to think over the Messages API, where that is by effort (`adaptive`) and not
 * by a budget of tokens: a budget is what Pi sends a model it is told nothing of, and Claude 4.7 and later refuse it
 * (400, "This model requires adaptive thinking"). Nothing for a model that takes a budget (Claude 4.5 and earlier,
 * Mythos Preview), and for one that is not Claude. `off: null`: the model cannot be told not to think, so Pi leaves
 * thinking out rather than say `disabled`. Never `supportsMidConvoEffort`: what Pi sends for it is Anthropic's own
 * beta, which another provider of the same format may refuse.
 */
export function claudeThinking(id: string): ClaudeThinking | undefined {
  const claude = parseClaude(id);
  if (!claude) return undefined;
  const { family } = claude;
  if (family === "mythos" && !claude.version) return undefined;
  const [major, minor] = claude.version ?? [0, 0];
  const from = (a: number, b: number) => major > a || (major === a && minor >= b);
  const levels = { minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };
  if (family === "fable" || family === "mythos" || from(6, 0) || ((family === "opus" || family === "sonnet") && from(5, 5))) {
    return { compat: { forceAdaptiveThinking: true, supportsTemperature: false }, thinkingLevelMap: { off: null, ...levels } };
  }
  if (family && from(4, 7)) return { compat: { forceAdaptiveThinking: true, supportsTemperature: false }, thinkingLevelMap: levels };
  if ((family === "opus" || family === "sonnet") && from(4, 6)) return { compat: { forceAdaptiveThinking: true }, thinkingLevelMap: { max: "max" } };
  return undefined;
}

/**
 * The `pill` provider's registration, or null where the run is not on the gateway (its own account, or no token). Each
 * model's caps are `modelCaps` of `registry`, `live` or kept ([`GatewayCaps`]); a Claude model on the Messages API is
 * registered with how it thinks too (`claudeThinking`).
 */
export function providerConfig(env: Env, registry?: Record<string, PartialModelCaps>, live = true) {
  const address = env.PILL_MODELS_AT?.trim();
  if (!address || !env.PILL_MODEL_KEY) return null;
  const ids = modelIds(env.PILL_API_MODELS, env.PILL_MODEL);
  if (!ids.length) return null;
  const { api, baseUrl } = apiFor(env.PILL_MODEL_FORMAT, address);
  return {
    name: "pill",
    baseUrl,
    // Read from the run's environment when a request is made: never written down.
    apiKey: "$PILL_MODEL_KEY",
    api,
    models: ids.map((id) => ({
      type: "chat" as const,
      id,
      name: id,
      ...modelCaps(id, registry, live),
      ...(api === "anthropic-messages" ? claudeThinking(id) : undefined),
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    })),
  };
}

interface Pending {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
}

/** How long Pi waits for the thread tools before it starts without them. */
export const TOOLS_WAIT_MS = 5_000;

/** One line-per-message JSON-RPC connection to the node's tool server, opened with the thread's key. */
export class ToolLine {
  private socket: Socket | null = null;
  private buffer = "";
  private next = 0;
  private pending = new Map<number, Pending>();
  private opening: Promise<void> | null = null;
  private notices = new Map<string, () => void>();
  private at: string;
  private key: string;
  constructor(at: string, key: string) {
    this.at = at;
    this.key = key;
  }

  /** Calls `handler` each time the server sends the notice `method` (one with no id). */
  onNotice(method: string, handler: () => void) {
    this.notices.set(method, handler);
  }

  private fail(error: Error) {
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
  }

  private read(line: string) {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof message?.id !== "number") {
      if (typeof message?.method === "string") this.notices.get(message.method)?.();
      return;
    }
    const waiting = this.pending.get(message.id);
    if (!waiting) return;
    this.pending.delete(message.id);
    if (message.error) waiting.reject(new Error(message.error.message ?? "the tool server refused"));
    else waiting.resolve(message.result);
  }

  private open(): Promise<void> {
    if (this.opening) return this.opening;
    if (this.socket && !this.socket.destroyed) return Promise.resolve();
    const at = this.at.replace(/^tcp:\/\//, "");
    const colon = at.lastIndexOf(":");
    const host = at.slice(0, colon) || "127.0.0.1";
    const port = Number(at.slice(colon + 1));
    this.opening = new Promise<void>((resolve, reject) => {
      // Held from the start, so `close` ends a connection still being made too.
      const socket = connect({ host, port });
      this.socket = socket;
      socket.setEncoding("utf8");
      socket.once("connect", () => {
        socket.write(JSON.stringify({ key: this.key }) + "\n");
        resolve();
      });
      socket.on("data", (chunk: string) => {
        this.buffer += chunk;
        let at;
        while ((at = this.buffer.indexOf("\n")) >= 0) {
          const line = this.buffer.slice(0, at);
          this.buffer = this.buffer.slice(at + 1);
          this.read(line);
        }
      });
      const gone = (error?: Error) => {
        if (this.socket === socket) this.socket = null;
        this.buffer = "";
        const why = error ?? new Error("the node's tool server closed");
        reject(why);
        this.fail(why);
      };
      socket.on("error", (error) => gone(error));
      socket.on("close", () => gone());
    }).finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  private send(method: string, params: unknown, signal?: AbortSignal): Promise<any> {
    if (signal?.aborted) return Promise.reject(new Error("cancelled"));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      // Aborted (Pi's turn interrupted): the server is told, so the node stops waiting and the hub stops the work.
      const abort = () => {
        if (this.pending.delete(id)) this.notify("notifications/cancelled", { requestId: id, reason: "aborted" });
        reject(new Error("cancelled"));
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        resolve: (v) => {
          signal?.removeEventListener("abort", abort);
          resolve(v);
        },
        reject: (e) => {
          signal?.removeEventListener("abort", abort);
          reject(e);
        },
      });
      this.socket!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  /**
   * One request and its answer. With `waitMs`, a server that has not connected and answered by then is given up on:
   * the call fails and the connection is closed (a later call opens it again).
   */
  async call(method: string, params: unknown, signal?: AbortSignal, waitMs?: number): Promise<any> {
    const answer = this.open().then(() => this.send(method, params, signal));
    if (!waitMs) return answer;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`the node's tool server did not answer ${method} within ${waitMs} ms`));
        this.close();
      }, waitMs);
    });
    try {
      return await Promise.race([answer, late]);
    } finally {
      clearTimeout(timer);
      answer.catch(() => {});
    }
  }

  /** Tells the server something, with no answer. */
  notify(method: string, params?: unknown) {
    if (this.socket && !this.socket.destroyed && !this.opening) {
      this.socket.write(JSON.stringify({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }) + "\n");
    }
  }

  close() {
    this.socket?.destroy();
    this.socket = null;
  }
}

/** The text of a tool result's content. */
function textOf(result: any): string {
  return ((result?.content ?? []) as any[])
    .filter((c) => c?.type === "text")
    .map((c) => c.text)
    .join("\n");
}

/** Opens the MCP session with the node's tool server, within `waitMs`. */
export async function initialize(line: ToolLine, waitMs = TOOLS_WAIT_MS): Promise<void> {
  await line.call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "pill-pi", version: "1" } }, undefined, waitMs);
  line.notify("notifications/initialized");
}

/**
 * A tool's input schema as Pi hands it to the model, without the upper bounds (`maxLength`, `maxItems`,
 * `maxProperties`) a provider may enforce by cutting instead of refusing: under schema-constrained decoding a string
 * past its `maxLength` came out cut there, mid word, its tail dropped and nothing said, and the hub ran what was left
 * (B116 follow-up). Without them the call arrives whole and the hub stays the one to refuse it, in its own words. Only
 * schema keywords go, never a property of that name; a schema with nothing to drop is given back as it is.
 */
export const UPPER_BOUNDS = ["maxLength", "maxItems", "maxProperties"] as const;
const SCHEMA_MAPS = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"];
const SCHEMA_LISTS = ["anyOf", "oneOf", "allOf", "prefixItems"];
const SCHEMA_ONES = ["items", "additionalProperties", "additionalItems", "unevaluatedItems", "unevaluatedProperties", "contains", "propertyNames", "not", "if", "then", "else"];
const isNode = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
export function withoutUpperBounds<T>(schema: T, depth = 0): T {
  if (!isNode(schema) || depth > 64) return schema;
  let out: Record<string, unknown> = schema;
  const set = (key: string, value: unknown) => {
    if (out === schema) out = { ...schema };
    if (value === undefined) delete out[key];
    else out[key] = value;
  };
  const list = (nodes: unknown[]) => {
    let copy = nodes;
    nodes.forEach((node, i) => {
      const next = withoutUpperBounds(node, depth + 1);
      if (next === node) return;
      if (copy === nodes) copy = [...nodes];
      copy[i] = next;
    });
    return copy;
  };
  for (const key of UPPER_BOUNDS) if (key in schema) set(key, undefined);
  for (const key of SCHEMA_ONES) {
    const node = schema[key];
    const next = Array.isArray(node) ? list(node) : withoutUpperBounds(node, depth + 1);
    if (next !== node) set(key, next);
  }
  for (const key of SCHEMA_LISTS) {
    const nodes = schema[key];
    if (!Array.isArray(nodes)) continue;
    const next = list(nodes);
    if (next !== nodes) set(key, next);
  }
  for (const key of SCHEMA_MAPS) {
    const map = schema[key];
    if (!isNode(map)) continue;
    let copy = map;
    for (const [name, node] of Object.entries(map)) {
      const next = withoutUpperBounds(node, depth + 1);
      if (next === node) continue;
      if (copy === map) copy = { ...map };
      copy[name] = next;
    }
    if (copy !== map) set(key, copy);
  }
  return out as T;
}

type ToolsApi = Pick<ExtensionAPI, "registerTool"> & Partial<Pick<ExtensionAPI, "getActiveTools" | "setActiveTools">>;

/**
 * Registers the thread tools the server lists now, each as the hub describes it, and takes out of Pi's active tools
 * those of `registered` it no longer lists (Pi can't take a tool away; a tool that comes back is registered again,
 * which makes it active). Gives the names registered now.
 */
export async function syncThreadTools(pi: ToolsApi, line: ToolLine, registered: Set<string> = new Set(), waitMs = TOOLS_WAIT_MS): Promise<string[]> {
  const listed = ((await line.call("tools/list", {}, undefined, waitMs))?.tools ?? []) as any[];
  const now: string[] = [];
  for (const name of THREAD_TOOLS) {
    const tool = listed.find((t) => t?.name === name);
    if (!tool) continue;
    pi.registerTool({
      name,
      label: LABELS[name] ?? name,
      description: String(tool.description ?? name),
      parameters: withoutUpperBounds(tool.inputSchema ?? { type: "object", properties: {} }),
      async execute(_id: string, args: unknown, signal?: AbortSignal) {
        const result = await line.call("tools/call", { name, arguments: args ?? {} }, signal);
        if (result?.isError) throw new Error(textOf(result) || `${name} failed`);
        return { content: result?.content ?? [], details: result?.structuredContent ?? {} };
      },
    } as any);
    now.push(name);
  }
  const gone = [...registered].filter((name) => !now.includes(name));
  if (gone.length && pi.getActiveTools && pi.setActiveTools) {
    pi.setActiveTools(pi.getActiveTools().filter((name) => !gone.includes(name)));
  }
  registered.clear();
  for (const name of now) registered.add(name);
  return now;
}

/** Registers the thread tools the hub offers this thread. Gives the names registered. */
export async function registerThreadTools(pi: ToolsApi, line: ToolLine, waitMs = TOOLS_WAIT_MS): Promise<string[]> {
  await initialize(line, waitMs);
  return syncThreadTools(pi, line, new Set(), waitMs);
}

/**
 * Whether the engine running Pi already bridges the node's tool server (`pill`) into it, as `pill_thread_create` and
 * the rest of the hub's tools (its `ZERON_PI_MCP…` bridges): then the thread tools are there once already.
 */
export function bridged(env: Env): boolean {
  return Object.entries(env).some(([name, value]) => {
    if (!name.startsWith("ZERON_PI_MCP") || !value) return false;
    try {
      return JSON.parse(value)?.name === "pill";
    } catch {
      return false;
    }
  });
}

/**
 * How long a shell command the model gives no `timeout` may run, in seconds: ten minutes. Pi's own `bash` waits on
 * such a command for ever, and while it runs Pi reads nothing sent to the turn, so one that hangs (a prompt for
 * input, a server started in the foreground, a lock never let go) held the thread running, and its role's room
 * taken, for as long as it hung (B79). Ten minutes is far past what a command run here ought to take, as builds and
 * test suites run as jobs on the cloud sandbox, not in the thread's shell; a command that does need longer says so
 * with its own `timeout`, which is always kept. One that runs out is ended by Pi, which tells the model how long it
 * ran, so it can run it again with a longer `timeout`.
 */
export const BASH_TIMEOUT_S = 600;
/** The shell tools of Pi's that take a `timeout` in seconds. */
export const SHELL_TOOLS = ["bash", "powershell"] as const;

/** The shortest and longest timeout Pi's shell takes, in seconds: Pi refuses one past 2147483.647 s (a 32-bit timer). */
export const SHELL_TIMEOUT_RANGE_S = [1, 2_147_483] as const;

/**
 * The longest a shell command with no `timeout` of its own may run, in seconds, from `PILL_PI_BASH_TIMEOUT_S`:
 * `undefined` (no ceiling, as Pi has by itself) for `off`, `none` or any zero (`0`, `0.0`, `00`); otherwise the
 * seconds given, held to what Pi takes (`SHELL_TIMEOUT_RANGE_S`), so a huge value means "practically none" rather
 * than every call refused, and a tiny one never ends every command at once. `BASH_TIMEOUT_S` when unset, or not a
 * number of seconds above nothing.
 */
export function bashTimeoutSeconds(env: Env): number | undefined {
  const set = env.PILL_PI_BASH_TIMEOUT_S?.trim().toLowerCase();
  if (!set) return BASH_TIMEOUT_S;
  if (set === "off" || set === "none") return undefined;
  const seconds = Number(set);
  if (seconds === 0) return undefined;
  if (!Number.isFinite(seconds) || seconds < 0) return BASH_TIMEOUT_S;
  const [least, most] = SHELL_TIMEOUT_RANGE_S;
  return Math.min(most, Math.max(least, seconds));
}

/** What the model is told of the ceiling, once in its system prompt, so it gives a longer command its own `timeout`. */
export function shellTimeoutNote(seconds: number): string {
  return `Shell commands (bash, powershell) given no \`timeout\` are stopped after ${seconds}s: pass a longer \`timeout\` (in seconds) for a command you expect to run longer.`;
}

/**
 * Adds the ceiling's note to the system prompt Pi is about to start a run with (its addendum, which Pi keeps also
 * under a custom prompt), once, and only where a shell tool is offered (Pi offers `bash` when no tools are named).
 * Gives whether it was added.
 */
export function withShellTimeoutNote(options: { selectedTools?: string[]; appendSystemPrompt?: string } | undefined, seconds: number): boolean {
  if (!options) return false;
  const tools = options.selectedTools ?? [];
  if (tools.length && !tools.some((name) => (SHELL_TOOLS as readonly string[]).includes(name))) return false;
  const note = shellTimeoutNote(seconds);
  const now = options.appendSystemPrompt ?? "";
  if (now.includes(note)) return false;
  options.appendSystemPrompt = now ? `${now}\n\n${note}` : note;
  return true;
}

/**
 * Gives a shell call the model made with no `timeout` the default ceiling, in place (Pi runs the call with the input
 * its `tool_call` handlers leave). A `timeout` the model gave is kept as it is, and any other tool is left alone.
 * Gives whether the call was changed.
 */
export function withDefaultTimeout(event: { toolName?: string; input?: unknown }, seconds: number | undefined): boolean {
  if (seconds === undefined || !(SHELL_TOOLS as readonly string[]).includes(event.toolName ?? "")) return false;
  const input = event.input;
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const args = input as Record<string, unknown>;
  if (args.timeout !== undefined && args.timeout !== null) return false;
  args.timeout = seconds;
  return true;
}

export default async function pill(pi: ExtensionAPI, wait?: number) {
  const waitMs = typeof wait === "number" && wait > 0 ? wait : TOOLS_WAIT_MS;
  const env = process.env as Env;
  // First, before anything that may return early: a shell command never runs unbounded for want of a `timeout`.
  const shellTimeout = bashTimeoutSeconds(env);
  if (shellTimeout !== undefined) {
    pi.on("tool_call", (event) => {
      withDefaultTimeout(event, shellTimeout);
      return undefined;
    });
    pi.on("before_agent_start", (event) => {
      withShellTimeoutNote(event.systemPromptOptions, shellTimeout);
      return undefined;
    });
  }
  // What the gateway knows of each model, asked once before the provider is registered (a few seconds at most), while
  // the tool server's session opens beside it: a slow gateway never holds up the tools, nor slow tools the provider.
  const address = env.PILL_MODELS_AT?.trim();
  const capsDir = env.PI_CODING_AGENT_DIR?.trim() || undefined;
  const capsPromise: Promise<GatewayCaps | undefined> =
    address && env.PILL_MODEL_KEY ? gatewayCaps(address, env.PILL_MODEL_KEY, capsDir, Math.min(waitMs, CAPS_WAIT_MS)).catch(() => undefined) : Promise.resolve(undefined);
  const at = env.PILL_TOOLS_AT?.trim();
  const key = env.PILL_TOOLS_KEY?.trim();
  const line = at && key && !bridged(env) ? new ToolLine(at, key) : undefined;
  // Settled at once either way, so its failure is never unhandled while the caps are awaited.
  const opened: Promise<Error | undefined> | undefined = line
    ? initialize(line, waitMs).then(
        () => undefined,
        (error) => (error instanceof Error ? error : new Error(String(error))),
      )
    : undefined;
  const caps = await capsPromise;
  try {
    // A format this copy does not speak throws here, said where the run's errors are read.
    const provider = providerConfig(env, caps?.registry, caps?.live ?? true);
    if (provider) pi.registerProvider(PROVIDER, provider as any);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    // The tool server's session is already opening: never left open behind a failed start.
    line?.close();
    throw error;
  }
  if (!line || !opened) return;
  const registered = new Set<string>();
  try {
    const failed = await opened;
    if (failed) throw failed;
    await syncThreadTools(pi, line, registered, waitMs);
  } catch (error) {
    // The thread runs on without them: said, never fatal.
    process.stderr.write(`pill: the thread tools could not be loaded: ${(error as Error).message}\n`);
    line.close();
    return;
  }
  // The hub's tools for the thread change (a peer comes or goes): list them again, one listing at a time.
  let listing: Promise<unknown> = Promise.resolve();
  line.onNotice("notifications/tools/list_changed", () => {
    listing = listing
      .then(() => syncThreadTools(pi, line, registered, waitMs))
      .catch((error) => process.stderr.write(`pill: the thread tools could not be listed again: ${(error as Error).message}\n`));
  });
  pi.on("session_shutdown", () => line.close());
}
