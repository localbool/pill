// WayBench's multi-family fact extractor: the panel reads a reply, the
// vote settles its facts, and the cache keeps every model's reading.
//
//   const ex = createExtractor({ panel, cache });
//   const { facts, splits, votes } = await ex.extract({ member, request, reply });
//
// Graders get `facts` (rules.mjs turns them into criteria) and `splits` (the
// facts that rested on a 2-1 vote). Every model's answer goes through
// `parseFacts`. A transient failure of the call (a 429 or 5xx, no
// capacity, a rate limit, a timeout, a dropped connection) is retried up to
// `retries` times with exponential backoff and jitter; an answer that does
// not parse (whatever its words) or any other failure is retried once, at
// once. A model still failing is an
// infrastructure error (`err.infra`), never a failed trial.

import { buildPrompt, extractorHash, parseFacts } from "./prompt.mjs";
import { cacheKey, createCache } from "./cache.mjs";
import { majority } from "./vote.mjs";
import { configError, panelFromEnv } from "./adapters.mjs";

export { EXTRACTOR_HASH, EXTRACTOR_VERSION, FACTS, FACT_NAMES, PRIMITIVES, defaultFacts, withDefaults } from "./prompt.mjs";

/** The words of a failure that passes: the provider busy, limited or unreachable for a moment. */
const TRANSIENT = /\b(?:429|500|502|503|504)\b|no capacity|rate[ _-]?limit|overloaded|time(?:d)?[ _-]?out|aborted|ECONNRESET|ETIMEDOUT|fetch failed|network/i;
const TRANSIENT_STATUS = new Set([429, 500, 502, 503, 504]);

/** Whether a model's failure is transient (worth waiting out), not a bad answer or a bad request. */
export function isTransientError(e) {
  if (e == null) return false;
  const status = Number(e.status ?? e.statusCode ?? e.response?.status);
  if (TRANSIENT_STATUS.has(status)) return true;
  if (typeof e.code === "string" && /^(?:ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|UND_ERR_\w+)$/.test(e.code)) return true;
  if (e.name === "AbortError" || e.name === "TimeoutError") return true;
  return TRANSIENT.test(String(e.message ?? e)) || (e.cause != null && e.cause !== e && isTransientError(e.cause));
}

/** The wait before transient retry `attempt` (0 first): `min(maxDelayMs, retryDelayMs * 2^attempt)`, jittered to 75%..125%. */
export function backoffDelay(attempt, { retryDelayMs = 2000, maxDelayMs = 25_000, random = Math.random } = {}) {
  return Math.min(maxDelayMs, retryDelayMs * 2 ** attempt) * (0.75 + 0.5 * random());
}

const pause = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * An extractor over `panel` (adapters, an odd number: three by default, one
 * per family). `cache` a `createCache()` (a memory one by default);
 * `retries` the transient retries per model per reply, each after
 * `backoffDelay` (`retryDelayMs`, `maxDelayMs`); an answer that does not
 * parse is retried at most once (none with `retries: 0`), at once. `sleep`
 * waits (tests).
 */
export function createExtractor({ panel, cache = createCache(), retries = 4, retryDelayMs = 2000, maxDelayMs = 25_000, sleep = pause, random = Math.random } = {}) {
  if (!Array.isArray(panel) || !panel.length) throw configError("an extractor needs a panel of at least one adapter");
  if (panel.length % 2 === 0) throw configError(`an extractor's panel is odd-sized, so every vote has a majority: ${panel.length}`);
  const hash = extractorHash(panel.map((a) => ({ id: a.id })));
  const otherRetries = Math.min(1, retries);
  const readOne = async (adapter, prompt) => {
    const key = cacheKey({ model: adapter.id, prompt });
    const kept = cache.get(key);
    if (kept) return kept;
    let last = null;
    let transient = 0;
    let other = 0;
    for (;;) {
      // The call and the reading apart: a reading's error quotes the model's reply, whose words
      // ("network", "503", "rate limit") must never make a bad answer look like a busy provider.
      let raw;
      let called = false;
      try {
        raw = await adapter.complete(prompt);
        called = true;
        const facts = parseFacts(raw);
        cache.set(key, facts);
        return facts;
      } catch (e) {
        last = e;
        if (!called && isTransientError(e)) {
          if (transient >= retries) break;
          await sleep(backoffDelay(transient, { retryDelayMs, maxDelayMs, random }));
          transient += 1;
        } else {
          if (other >= otherRetries) break;
          other += 1;
        }
      }
    }
    const err = new Error(`extractor ${adapter.id} failed after ${transient + other + 1} tries: ${String(last?.message ?? last).slice(0, 300)}`);
    err.infra = true;
    throw err;
  };
  return {
    hash,
    panel: panel.map((a) => ({ id: a.id, family: a.family })),
    cache,
    /** The settled facts of one reply; `history` the earlier turns of its thread (`[{ member, reply }]`). */
    async extract({ member = "", request = "", reply = "", history = [] } = {}) {
      const prompt = buildPrompt({ member, request, reply, history });
      const votes = await Promise.all(panel.map((a) => readOne(a, prompt)));
      return majority(votes, { reply });
    },
  };
}

let shared;
/**
 * The extractor the environment names (adapters.mjs `panelFromEnv`), made
 * once per process; null when PILL_BENCH_EXTRACTOR=off. A disk cache when
 * PILL_BENCH_EXTRACTOR_CACHE names a folder.
 */
export function sharedExtractor(env = process.env) {
  if (shared !== undefined) return shared;
  const panel = panelFromEnv(env);
  shared = panel ? createExtractor({ panel, cache: createCache({ dir: env.PILL_BENCH_EXTRACTOR_CACHE || null }) }) : null;
  return shared;
}

/** Forgets the shared extractor (tests). */
export function resetSharedExtractor() {
  shared = undefined;
}
