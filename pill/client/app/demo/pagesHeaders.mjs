/**
 * dist/_headers as Cloudflare Pages reads and applies it, for `run.mjs --pages` and the static-host test. It reads a
 * file as pill/scripts/deploy-app-pages.py's `parse_headers` and `served_headers` do, except where that check refuses
 * outright: a path a URL parser would rewrite (`/a/../*`, `%41`) is normalised here, as Pages does, and a header name
 * workerd refuses throws here, as it does there. After workers-sdk's workers-shared parseHeaders and validateUrl,
 * constructHeaders in Pages mode, the asset worker's generateRuleRegExp and generateRulesMatcher, and the Pages asset
 * handler's attachHeaders on workerd's Headers:
 *
 * - The file is split on "\n", every line trimmed (JavaScript's trim()), blanks and `#` comments skipped, and only then
 *   is a line over 2000 UTF-16 code units dropped.
 * - A line starting `/` or `scheme://` is a path. Pages takes `/…` or `https://host/…` (no port), its path as a URL
 *   parser reads it, and refuses one with two `*`, or `*` beside `:splat`; the header lines under a refused path are
 *   skipped until the next path. Reading stops at a path line once 100 rules come before the one still being read
 *   (`>= 100`, not counting that one: 101 rules are kept).
 * - `Name: value` adds a header (a name said again in a rule is joined with a comma); `! Name` (with the space) takes
 *   off what earlier rules set, the rest of the line its name as written, and `!Name` is dropped. A rule saying
 *   nothing is dropped. Names go to a real Headers unchecked, so `!  Name`, `! X Foo` or `X(Foo): v` throws a
 *   TypeError for every path the rule matches, as a request there fails on Pages.
 * - A path named twice keeps only its last rule, at the first one's place (`rules[path] = rule`, nothing merged).
 * - `*` is any run of characters, `:name` one segment (one label in a host); a rule whose regex fails to compile (a
 *   placeholder named twice) never matches. A host rule is matched against `https://<host><path>`, any other against
 *   the path alone. Every rule that matches applies, in that order, its `! ` names first, then its own headers.
 */

const LINE_MOST = 2000;
const RULES_MOST = 100;
const UNSET = "! ";
const PATH_LINE = /^([^\s]+:\/\/|^\/)/;
const HOST_RULE = /^https:\/\/+(?<host>[^/]+)\/?(?<path>.*)/;
const HOST_PORT = /.*:\d+$/;
const ESCAPE = /[-/\\^$*+?.()|[\]{}]/g;
const HOST_PLACEHOLDER = /(?<=^https:\\\/\\\/[^/]*?):([A-Za-z]\w*)(?=\\)/g;
const PLACEHOLDER = /:([A-Za-z]\w*)/g;

/** A path as a URL parser keeps it (extractPathname): no query or fragment, dot segments resolved, escaped. */
const pathname = (path) => new URL(`//${path.startsWith("/") ? path : `/${path}`}`, "relative://").pathname;

/** A path line as Pages keeps it, or null when it refuses it. */
function rulePath(line) {
  const host = HOST_RULE.exec(line);
  let path;
  try {
    if (host?.groups?.host) {
      if (HOST_PORT.test(host.groups.host)) return null;
      path = `https://${host.groups.host}${pathname(host.groups.path)}`;
    } else if (line.startsWith("/")) path = pathname(line);
    else return null;
  } catch {
    return null;
  }
  const stars = (path.match(/\*/g) ?? []).length;
  if (stars > 1 || (stars > 0 && /:splat(?!\w)/.test(path))) return null;
  return path;
}

/** The regex Pages matches a rule with, or null where its own fails to compile. */
function ruleRegExp(rule) {
  let rx = rule.split("*").map((p) => p.replace(ESCAPE, "\\$&")).join("(?<splat>.*)");
  for (const m of rx.matchAll(HOST_PLACEHOLDER)) rx = rx.split(m[0]).join(`(?<${m[1]}>[^/.]+)`);
  for (const m of rx.matchAll(PLACEHOLDER)) rx = rx.split(m[0]).join(`(?<${m[1]}>[^/]+)`);
  try {
    return new RegExp(`^${rx}$`);
  } catch {
    return null;
  }
}

/** _headers' text as the rules Pages keeps, in the order it matches them: [{path, re, set: [[name, value]], unset}]. */
export function parseHeaders(text) {
  const parsed = [];
  let rule = null;
  let skipping = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.length > LINE_MOST) continue;
    if (PATH_LINE.test(line)) {
      skipping = false;
      if (parsed.filter((r) => r !== rule && (r.set.length || r.unset.length)).length >= RULES_MOST) break;
      const path = rulePath(line);
      rule = path === null ? null : { path, set: [], unset: [] };
      if (rule) parsed.push(rule);
      else skipping = true;
      continue;
    }
    if (skipping || !rule) continue;
    const at = line.indexOf(":");
    if (at < 0) {
      // As written after `! `: Pages trims nothing more, and Headers refuses a name that is no token.
      if (line.startsWith(UNSET)) rule.unset.push(line.slice(UNSET.length));
      continue;
    }
    const name = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (name && !name.includes(" ") && value) rule.set.push([name, value]);
  }
  const kept = new Map();
  for (const r of parsed) if (r.set.length || r.unset.length) kept.set(r.path, r);
  return [...kept.values()].map((r) => ({ ...r, re: ruleRegExp(r.path) }));
}

/**
 * The headers Pages sends for `path` at `host` under `rules`: {lowercased name: value}, applied through a real Headers
 * as Pages' asset handler does, so a name or value it refuses throws a TypeError here too.
 */
export function servedHeaders(rules, host, path) {
  const headers = new Headers();
  for (const r of rules) {
    if (!r.re?.test(r.path.startsWith("https://") ? `https://${host}${path}` : path)) continue;
    for (const name of r.unset) headers.delete(name);
    for (const [name, value] of r.set) headers.append(name, value);
  }
  return Object.fromEntries(headers);
}
