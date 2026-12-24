// An accessibility tree as indented lines, one node a line: `role` or `role "name"`, two spaces a level, its text as
// `text "…"` beneath it. The shape `test/ask-figures-shots.mjs --webkit` checks, from either reading Playwright gives:
// the engine's own tree (`page.accessibility.snapshot`, gone from Playwright 1.66) or `locator.ariaSnapshot()`'s YAML.

/** A `page.accessibility.snapshot()` node, every node kept, as lines. */
export function treeLines(node) {
  const out = [];
  const walk = (x, depth = 0) => {
    if (!x) return;
    out.push(`${"  ".repeat(depth)}${x.role}${x.name ? ` "${x.name}"` : ""}`);
    for (const c of x.children ?? []) walk(c, depth + 1);
  };
  walk(node);
  return out;
}

/** A YAML scalar as Playwright writes one: plain, `'single'` (`''` a quote) or `"double"` (JSON's escapes). */
function scalar(s) {
  const t = s.trim();
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) return t.slice(1, -1).replace(/''/g, "'");
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
    try {
      return JSON.parse(t);
    } catch {
      return t.slice(1, -1);
    }
  }
  return t;
}

/** Where a `"…"` that opens at `i` closes (its index), JSON's backslash escapes skipped; -1 when it never does. */
function closeQuote(s, i) {
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === "\\") j++;
    else if (s[j] === '"') return j;
  }
  return -1;
}

/** An entry after its `- `, split at the colon that ends its key: [key, value or null, whether children follow]. */
function entry(rest) {
  let end = -1;
  if (rest.startsWith("'")) {
    // A quoted key: `''` is a quote inside it.
    for (let j = 1; j < rest.length; j++) {
      if (rest[j] === "'" && rest[j + 1] === "'") j++;
      else if (rest[j] === "'") {
        end = j + 1;
        break;
      }
    }
    if (end < 0) end = rest.length;
  } else {
    // A plain key: the first `:` then a space or the end, outside a quoted name.
    for (let j = 0; j < rest.length; j++) {
      if (rest[j] === '"') {
        const k = closeQuote(rest, j);
        if (k < 0) break;
        j = k;
      } else if (rest[j] === ":" && (j + 1 === rest.length || rest[j + 1] === " ")) {
        end = j;
        break;
      }
    }
    if (end < 0) end = rest.length;
  }
  const key = scalar(rest.slice(0, end));
  const tail = rest.slice(end).trimEnd();
  if (!tail.startsWith(":")) return [key, null, false];
  const value = tail.slice(1).trim();
  return value ? [key, scalar(value), false] : [key, null, true];
}

/** A key (`role`, `role "name"`, `role /regex/`, then `[attr]`s) as a line: `role` or `role "name"`, its attributes left out. */
function node(key) {
  const sp = key.indexOf(" ");
  const role = sp < 0 ? key : key.slice(0, sp);
  const rest = sp < 0 ? "" : key.slice(sp + 1).trimStart();
  if (rest.startsWith('"')) {
    const k = closeQuote(rest, 0);
    if (k > 0) {
      let name;
      try {
        name = JSON.parse(rest.slice(0, k + 1));
      } catch {
        name = rest.slice(1, k);
      }
      return name ? `${role} "${name}"` : role;
    }
  }
  if (rest.startsWith("/")) {
    const k = rest.lastIndexOf("/");
    if (k > 0) return `${role} "${rest.slice(0, k + 1)}"`;
  }
  return role;
}

/**
 * `locator.ariaSnapshot()`'s YAML as lines in `treeLines`' shape: `- role "name":` a node (its children indented under
 * it), `- role "name": text` a node with its text beneath, `- text: …` text itself; `- /url: …` and the like (a node's
 * properties) are left out.
 */
export function ariaLines(yaml) {
  const out = [];
  for (const raw of String(yaml ?? "").split("\n")) {
    if (!raw.trim()) continue;
    const m = /^( *)- (.*)$/.exec(raw);
    if (!m) continue;
    const depth = Math.floor(m[1].length / 2);
    const pad = "  ".repeat(depth);
    const [key, value] = entry(m[2]);
    if (key.startsWith("/")) continue;
    if (key === "text") {
      if (value) out.push(`${pad}text "${value}"`);
      continue;
    }
    out.push(pad + node(key));
    if (value) out.push(`${pad}  text "${value}"`);
  }
  return out;
}
