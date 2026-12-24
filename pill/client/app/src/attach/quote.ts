// The lines a diff comment is on, taken from the file's unified patch, so
// the agent reads what the person saw: new-side lines by number, or old.

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
export const QUOTE_MOST = 600;

/** Lines `start` to `end` of one side of a patch, joined; "" when none are in it. */
export function quoteOf(patch: string, start: number, end: number, side: "new" | "old" = "new"): string {
  const [a, b] = start <= end ? [start, end] : [end, start];
  let oldAt = 0;
  let newAt = 0;
  let inHunk = false;
  const out: string[] = [];
  for (const line of patch.split("\n")) {
    const h = HUNK.exec(line);
    if (h) {
      oldAt = Number(h[1]);
      newAt = Number(h[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk || line.startsWith("\\")) continue;
    const mark = line[0];
    const body = line.slice(1);
    if (mark === "+") {
      if (side === "new" && newAt >= a && newAt <= b) out.push(body);
      newAt++;
    } else if (mark === "-") {
      if (side === "old" && oldAt >= a && oldAt <= b) out.push(body);
      oldAt++;
    } else if (mark === " " || line === "") {
      if ((side === "new" ? newAt : oldAt) >= a && (side === "new" ? newAt : oldAt) <= b) out.push(body);
      oldAt++;
      newAt++;
    }
  }
  const text = out.join("\n");
  return text.length > QUOTE_MOST ? `${text.slice(0, QUOTE_MOST)}…` : text;
}
