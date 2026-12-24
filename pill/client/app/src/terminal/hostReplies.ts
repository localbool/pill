// What xterm.js would answer on its own, kept off the wire. A terminal's node answers its program's queries itself
// (`host_replies: true`, Wave 1's `HostReplies`: device attributes, status, position, modes), so the device's screen
// answering too would type a second answer into the shell. Its colours (OSC 4, 10, 11, 12) and DECRQSS the node does not
// answer yet, and neither does a screen: several may show one terminal, each in its own theme.
//
// Three layers:
// - the parser (`muteHostQueries`): each query is taken before xterm.js sees it, so no answer is made;
// - what is sent (`stripHostReplies`): what still reads as an answer is taken out;
// - output drawn again (`typedOnly`: a tab shown again, a reload, a lag): its queries were asked of a screen long gone,
//   and whatever runs now would be typed the answers. Nothing xterm.js sends by itself goes then, a focus report on
//   `CSI ? 1004 h` with the rest: only what a key or a paste makes does.
//
// Pure: the parser is passed in, so a test stands one in.

/** The parser hooks of xterm.js that this needs (`Terminal.parser`). */
export interface QueryParser {
  registerCsiHandler(id: { prefix?: string; intermediates?: string; final: string }, callback: (params: (number | number[])[]) => boolean): { dispose(): void };
  registerOscHandler(ident: number, callback: (data: string) => boolean): { dispose(): void };
  registerDcsHandler(id: { prefix?: string; intermediates?: string; final: string }, callback: (data: string, params: (number | number[])[]) => boolean): { dispose(): void };
}

const first = (params: (number | number[])[]): number => {
  const p = params[0];
  return typeof p === "number" ? p : Array.isArray(p) ? (p[0] ?? 0) : 0;
};

/** Whether a colour sequence asks for one: any of its parts is `?` (`?`, `?;?`, `1;?`, `rgb:0/0/0;?`). */
const asksColor = (data: string): boolean => data.split(";").some((part) => part.trim() === "?");

/** Takes the host's queries before xterm.js answers them. Returns the undo. */
export function muteHostQueries(parser: QueryParser): () => void {
  const held = [
    // DA1 (`CSI c`), DA2 (`CSI > c`) and DA3 (`CSI = c`): what terminal this is.
    parser.registerCsiHandler({ final: "c" }, () => true),
    parser.registerCsiHandler({ prefix: ">", final: "c" }, () => true),
    parser.registerCsiHandler({ prefix: "=", final: "c" }, () => true),
    // DSR: 5 (status) and 6 (cursor position); any other is no query. DEC's own, all of them.
    parser.registerCsiHandler({ final: "n" }, (params) => first(params) === 5 || first(params) === 6),
    parser.registerCsiHandler({ prefix: "?", final: "n" }, () => true),
    // DECRQM: whether a mode is set, ANSI's and DEC's.
    parser.registerCsiHandler({ intermediates: "$", final: "p" }, () => true),
    parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, () => true),
    // DECRQSS: a setting asked for.
    parser.registerDcsHandler({ intermediates: "$", final: "q" }, () => true),
    // The palette, the text, the ground and the cursor, asked for with `?`: setting one is still xterm.js's.
    ...[4, 10, 11, 12].map((n) => parser.registerOscHandler(n, asksColor)),
  ];
  return () => held.forEach((h) => h.dispose());
}

// Answers no key makes: DA1 and DA2, DA3, DSR's status, DECRPM, DECRQSS's, and a colour or the clipboard said back. A
// position report (`CSI r ; c R`) is not among them: it is the same bytes as Shift+F3, and its query never gets through.
const ANSWERS = /\x1b\[[?>][0-9;]*c|\x1bP!\|[0-9A-Fa-f]*\x1b\\|\x1b\[[03]n|\x1b\[\??[0-9]+;[0-9]+\$y|\x1bP[01]\$r[^\x1b]*\x1b\\|\x1b\](?:4;[0-9]+|1[012]);rgb:[0-9A-Fa-f/]+(?:\x07|\x1b\\)|\x1b\]52;[^\x07\x1b]*(?:\x07|\x1b\\)/g;

const PASTE = "\x1b[200~";
const PASTE_END = "\x1b[201~";
// The marks of a bracketed paste, in seven bits or eight, and what any other sequence would begin with.
const MARKS = /(?:\x1b\[|\x9b)20[01]~|[\x1b\x9b]/g;

/**
 * A bracketed paste with any mark of its own taken out of its words: copied text that holds one would end the paste
 * early, and what follows would be typed as if by hand, Enter with it. Every other Escape goes too, so what is left
 * round one can't make another: once over the words, however they are nested.
 */
export function cleanPaste(data: string): string {
  if (!data.startsWith(PASTE)) return data;
  const words = data.slice(PASTE.length, data.endsWith(PASTE_END) ? -PASTE_END.length : undefined);
  return `${PASTE}${words.replace(MARKS, "")}${PASTE_END}`;
}

/** Input from `onData` as it may be sent: a paste made safe, the answers to the host's queries taken out. "" for nothing. */
export function stripHostReplies(data: string): string {
  if (data.startsWith(PASTE)) return cleanPaste(data);
  return data.includes("\x1b") ? data.replace(ANSWERS, "") : data;
}

// What a key sends that begins with Escape: itself, Alt with a key, the arrows, Home, End, Shift+Tab, F1 to F12 and the
// rest of the numbered ones, with their modifiers. Shift+F3 (`CSI 1 ; 2 R`) is a position report too, and is left out.
const KEY = /^\x1b(?:[^\]PX^_]|O[A-DFHP-S]|\[[A-DFHZ]|\[[0-9]+(?:;[0-9]+)?~|\[1;[0-9]+[A-DFHPQS])?$/;

/** The same while output is drawn again: only what a key or a paste makes, whatever xterm.js answers. */
export function typedOnly(data: string): string {
  if (data.startsWith("\x1b") && !data.startsWith(PASTE) && !KEY.test(data)) return "";
  return stripHostReplies(data);
}
