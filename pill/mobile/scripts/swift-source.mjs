// Reading Swift source for the static checks in this folder: code with its comments and string text blanked out, so
// a commented-out line or a string never passes for code.

/**
 * Swift source with every comment (line `//` and nested block ones) and the text of every string literal (`"…"`, `"""…"""`,
 * raw `#"…"#`) replaced by spaces. Newlines and length are kept, so an index into the result is one into the source.
 * Code inside a string's `\( … )` interpolation stays code.
 */
export function swiftCode(src) {
  const out = src.split("");
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  // Open string literals whose interpolation is being read as code: { hashes, multiline, depth }.
  const stack = [];
  let i = 0;

  /** Reads a string literal's text from `i` until it ends or an interpolation opens. */
  function readString(lit) {
    const close = (lit.multiline ? '"""' : '"') + "#".repeat(lit.hashes);
    const escape = "\\" + "#".repeat(lit.hashes);
    const start = i;
    while (i < src.length) {
      if (src.startsWith(escape, i)) {
        if (src[i + escape.length] === "(") {
          blank(start, i);
          i += escape.length + 1;
          lit.depth = 1;
          stack.push(lit);
          return;
        }
        i += escape.length + 1;
        continue;
      }
      if (src.startsWith(close, i)) {
        blank(start, i);
        i += close.length;
        return;
      }
      if (!lit.multiline && src[i] === "\n") break; // an unterminated single-line string ends at its line
      i++;
    }
    blank(start, i);
  }

  while (i < src.length) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? src.length : end;
      blank(i, stop);
      i = stop;
    } else if (c === "/" && src[i + 1] === "*") {
      const start = i;
      let depth = 0;
      while (i < src.length) {
        if (src[i] === "/" && src[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (src[i] === "*" && src[i + 1] === "/") {
          depth--;
          i += 2;
          if (depth === 0) break;
        } else i++;
      }
      blank(start, i);
    } else if (c === '"' || (c === "#" && /^#+"/.test(src.slice(i, i + 64)))) {
      let hashes = 0;
      while (src[i] === "#") {
        hashes++;
        i++;
      }
      const multiline = src.startsWith('"""', i);
      i += multiline ? 3 : 1;
      readString({ hashes, multiline, depth: 0 });
    } else if (stack.length && c === "(") {
      stack[stack.length - 1].depth++;
      i++;
    } else if (stack.length && c === ")") {
      const lit = stack[stack.length - 1];
      i++;
      if (--lit.depth === 0) {
        stack.pop();
        readString(lit);
      }
    } else i++;
  }
  return out.join("");
}
