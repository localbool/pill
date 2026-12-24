// A member's dictated message as the thread reads it (`dictation/signature.ts`): the signature is the last paragraph of
// their own words, which a discussion's first message may follow with its brief, and a message sent with comments or
// references with the hub's attached block. Pure, so the tests read it as it is.
//
// Before a brief, the member's own words are `splitBrief(text).own`, a prefix of `text`: everything after them (the
// brief, what goes unseen, the hub's block) is `text.slice(own.length)`, kept as it was. Never `words`, which carries
// the hub's block too and is then no prefix of `text`.

import { readAttached } from "../attach/format";
import { readDictationSignature, signedIf, withoutDictationSignature } from "../dictation/signature";
import { splitBrief } from "./brief";

/**
 * Whether a member's message was dictated: its own words (before a brief, or the comments and references listed after
 * them) end with the dictation signature. `allowAttached` false (`mayCarryAttached`: a message that came in on a
 * channel) reads a block in it as its words, never cutting it off. `allowDictated` false (`mayCarryDictated`: one a
 * channel brought in, another sender's) is never dictated: a signature in it is its sender's words, never the mark.
 */
export function dictatedMessage(text: string, brief = false, allowAttached = true, allowDictated = true): boolean {
  if (!allowDictated) return false;
  const b = brief ? splitBrief(text) : null;
  const words = b ? b.own : text;
  return readDictationSignature((allowAttached ? readAttached(words)?.words : undefined) ?? words).dictated;
}

/** A message's words with a dictated message's signature read off: before its brief, when it has one. */
export function withoutSpoken(text: string): string {
  const b = splitBrief(text);
  return b ? `${withoutDictationSignature(b.own)}${text.slice(b.own.length)}` : withoutDictationSignature(text);
}

/**
 * A member's message as an edit reads it: the dictation signature read off the end of their own words, which may be
 * followed by a brief (a discussion's first message); the brief, when there is one, kept after them as it was.
 */
export function spokenParts(text: string): { words: string; dictated: boolean; tail: string } {
  const b = splitBrief(text);
  const own = b ? b.own : text;
  const read = readDictationSignature(own);
  return { words: read.text, dictated: read.dictated, tail: b ? text.slice(own.length) : "" };
}

/** An edit's text signed again as its message was: the signature after the member's words, before any brief. */
export function resigned(text: string, dictated: boolean): string {
  const b = splitBrief(text);
  return b ? `${signedIf(b.own, dictated)}${text.slice(b.own.length)}` : signedIf(text, dictated);
}

/**
 * A queued message as the composer reads it (already cut where what goes unseen starts, `stripBriefContext`). Nothing
 * says whether it is a discussion's first message, so the signature at its very end reads it as the member's words
 * alone (which may well begin a paragraph "Brief: "); else it is read before a brief, as an edit reads one
 * (`spokenParts`). `tail` is empty unless it was read before a brief: only then is an edit of it re-signed there
 * (`resigned`).
 */
export function queuedParts(text: string): { words: string; dictated: boolean; tail: string } {
  const read = readDictationSignature(text);
  return read.dictated ? { words: read.text, dictated: true, tail: "" } : spokenParts(text);
}
