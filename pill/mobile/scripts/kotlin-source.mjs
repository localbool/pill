// Reading Kotlin source for the checks on the native bridge (`pill/scripts/check-mobile-ota-compat.mjs`), as
// `swift-source.mjs` reads Swift: code with its comments and string text blanked out. Kotlin is not Swift here: it has
// character literals (`'"'` opens no string), a raw string takes no backslash, and `${ … }` is its interpolation.

/** A character literal, whole: `'a'`, `'"'`, `'\n'`, `'\''`, `'\u0022'`. */
const CHAR = /'(?:[^'\\\n]|\\u[0-9a-fA-F]{4}|\\.)'/y;

/**
 * Kotlin source with every comment (line `//` and nested block ones) and the text of every literal (`"…"`, `"""…"""`,
 * `'…'`) replaced by spaces. Newlines and length are kept, so an index into the result is one into the source. Code in a
 * string's `${ … }` stays code.
 */
export function kotlinCode(src) {
  const out = src.split("");
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  // Open strings whose `${ … }` is being read as code: { raw, depth }.
  const stack = [];
  let i = 0;

  /** Reads a string's text from `i` until it ends or a `${` opens. */
  const readString = (lit) => {
    const start = i;
    while (i < src.length) {
      if (src.startsWith("${", i)) {
        blank(start, i);
        i += 2;
        lit.depth = 1;
        stack.push(lit);
        return;
      }
      if (lit.raw && src.startsWith('"""', i)) {
        // Quotes before the last three are text.
        while (src[i + 3] === '"') i++;
        blank(start, i);
        i += 3;
        return;
      }
      if (!lit.raw && src[i] === "\\") {
        i += 2;
        continue;
      }
      if (!lit.raw && src[i] === '"') {
        blank(start, i);
        i++;
        return;
      }
      if (!lit.raw && src[i] === "\n") break; // an unterminated string ends at its line
      i++;
    }
    blank(start, Math.min(i, src.length));
  };

  while (i < src.length) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      const end = src.indexOf("\n", i);
      const stop = end < 0 ? src.length : end;
      blank(i, stop);
      i = stop;
    } else if (c === "/" && src[i + 1] === "*") {
      const start = i;
      let depth = 0;
      while (i < src.length) {
        if (src.startsWith("/*", i)) {
          depth++;
          i += 2;
        } else if (src.startsWith("*/", i)) {
          i += 2;
          if (--depth === 0) break;
        } else i++;
      }
      blank(start, i);
    } else if (c === "'") {
      CHAR.lastIndex = i;
      const m = CHAR.exec(src);
      if (m) blank(i + 1, i + m[0].length - 1);
      i += m ? m[0].length : 1;
    } else if (c === "`") {
      // A name in backticks, which may hold a quote.
      const m = /^`[^`\n]+`/.exec(src.slice(i, i + 512));
      i += m ? m[0].length : 1;
    } else if (c === '"') {
      const raw = src.startsWith('"""', i);
      i += raw ? 3 : 1;
      readString({ raw, depth: 0 });
    } else {
      if (stack.length && c === "{") stack[stack.length - 1].depth++;
      i++;
      if (stack.length && c === "}" && --stack[stack.length - 1].depth === 0) readString(stack.pop());
    }
  }
  return out.join("");
}
