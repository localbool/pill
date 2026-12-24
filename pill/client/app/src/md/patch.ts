// A unified patch an ask shows (a `diff` block's `patch`), read hunk by hunk: each line with the file's own line number
// on its side, from the `@@ -old,count +new,count @@` headers. A header line (`--- a/x`, `+++ b/x`, `diff`, `index`)
// is one only outside a hunk: inside one, a removed line that starts `--` and an added one that starts `++` are lines.

export type Side = "old" | "new";
export type PatchLine = { kind: " " | "+" | "-"; text: string; old?: number; new?: number };
export type Hunk = { oldStart: number; newStart: number; lines: PatchLine[] };

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** The patch's hunks, in order; lines outside any hunk (file headers, words around it) are left out. */
export function parsePatch(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let hunk: Hunk | null = null;
  // Lines each side still has in the hunk: at none on both, it has ended.
  let oldLeft = 0;
  let newLeft = 0;
  let oldAt = 0;
  let newAt = 0;
  for (const raw of patch.replace(/\r\n/g, "\n").split("\n")) {
    const head = HEADER.exec(raw);
    // No line of a hunk starts `@@ `: its lines start with a space, `+` or `-`.
    if (head) {
      oldAt = Number(head[1]);
      newAt = Number(head[3]);
      oldLeft = head[2] === undefined ? 1 : Number(head[2]);
      newLeft = head[4] === undefined ? 1 : Number(head[4]);
      hunk = { oldStart: oldAt, newStart: newAt, lines: [] };
      hunks.push(hunk);
      continue;
    }
    if (!hunk || (oldLeft <= 0 && newLeft <= 0)) continue;
    if (raw.startsWith("\\")) continue; // "\ No newline at end of file"
    const mark = raw[0];
    const text = raw.slice(1);
    if (mark === "-" && oldLeft > 0) {
      hunk.lines.push({ kind: "-", text, old: oldAt++ });
      oldLeft--;
    } else if (mark === "+" && newLeft > 0) {
      hunk.lines.push({ kind: "+", text, new: newAt++ });
      newLeft--;
    } else if ((mark === " " || raw === "") && oldLeft > 0 && newLeft > 0) {
      hunk.lines.push({ kind: " ", text, old: oldAt++, new: newAt++ });
      oldLeft--;
      newLeft--;
    } else {
      // A line the header did not count: the hunk is over.
      oldLeft = 0;
      newLeft = 0;
    }
  }
  return hunks.filter((h) => h.lines.length > 0);
}

/** The text of the line numbered `line` on `side`, as the file has it; none when the patch does not show that line. */
export function lineAt(hunks: Hunk[], side: Side, line: number): string | null {
  for (const h of hunks) for (const l of h.lines) if (l[side] === line) return l.text;
  return null;
}

/** The line numbers the patch shows on `side`, in order. */
export function linesOn(hunks: Hunk[], side: Side): number[] {
  return hunks.flatMap((h) => h.lines.flatMap((l) => (l[side] === undefined ? [] : [l[side]!])));
}

/** The first changed line on `side`, else the first shown: where a note is put at first. */
export function firstChanged(hunks: Hunk[], side: Side): number | null {
  const mark = side === "new" ? "+" : "-";
  for (const h of hunks) for (const l of h.lines) if (l.kind === mark && l[side] !== undefined) return l[side]!;
  return linesOn(hunks, side)[0] ?? null;
}

/** Both sides, the hunks' lines only, for a view that takes a before and an after. */
export function sidesOf(hunks: Hunk[]): { before: string; after: string } {
  const before: string[] = [];
  const after: string[] = [];
  for (const h of hunks)
    for (const l of h.lines) {
      if (l.kind !== "+") before.push(l.text);
      if (l.kind !== "-") after.push(l.text);
    }
  return { before: before.join("\n"), after: after.join("\n") };
}

/**
 * The patch with the file headers a one-file patch needs to be drawn (`--- a/<path>`, `+++ b/<path>`), when it starts
 * at its first hunk without them.
 */
export function withFileHeaders(patch: string, path: string): string {
  const text = patch.replace(/\r\n/g, "\n");
  const first = text.search(/^@@ /m);
  if (first < 0) return text;
  const before = text.slice(0, first);
  if (/^--- /m.test(before) && /^\+\+\+ /m.test(before)) return text;
  const name = path.replace(/^\/+/, "") || "change";
  return `--- a/${name}\n+++ b/${name}\n${text.slice(first)}`;
}
