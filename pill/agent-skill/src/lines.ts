// The lines of a stream of JSON messages. Never Node's `readline`: it also ends a line at U+2028 and U+2029, which
// JSON leaves as they are inside a string, so a message holding one would be cut in two.

const LF = 10;

/** Each line of `input`, ended by `\n` alone (a last one without it too), as UTF-8. */
export async function* linesOf(input: NodeJS.ReadableStream): AsyncGenerator<string> {
  let held: Buffer[] = [];
  for await (const some of input) {
    let chunk = typeof some === "string" ? Buffer.from(some, "utf8") : (some as Buffer);
    for (let end = chunk.indexOf(LF); end >= 0; end = chunk.indexOf(LF)) {
      yield Buffer.concat([...held, chunk.subarray(0, end)]).toString("utf8");
      held = [];
      chunk = chunk.subarray(end + 1);
    }
    if (chunk.length) held.push(chunk);
  }
  if (held.length) yield Buffer.concat(held).toString("utf8");
}
