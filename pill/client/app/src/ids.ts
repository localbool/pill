// Ids as the hub parses them (`pill-proto` `ids.rs`): a kind's prefix, `_`, and a ULID: 26 Crockford letters, the first at
// most 7 (a ULID is 128 bits; the hub refuses one past them rather than wrap it). A frame naming one the hub cannot parse
// drops the whole line, so every recogniser that can lead to a frame reads this shape, and a route's id is checked with
// it before a typed read is asked. Pure: no imports, so a module tested under Node may take it.

/** A ULID's 26 letters as the hub parses them, for a pattern: the first `0`-`7`, then 25 Crockford letters. */
export const ULID_BODY = "[0-7][0-9A-HJKMNP-TV-Z]{25}";

const ID_SHAPE = /^[a-z]{2,8}_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** Whether `value` is an id of `prefix` (`"out"`, `"thr"`, …) the hub parses. */
export function isTypedId(prefix: string, value: unknown): value is string {
  return typeof value === "string" && value.startsWith(`${prefix}_`) && ID_SHAPE.test(value);
}

/** An outcome's id the hub parses (never "Other", a project's tasks in no outcome). */
export const isOutcomeId = (value: unknown): value is string => isTypedId("out", value);

/** A thread's id the hub parses. */
export const isThreadId = (value: unknown): value is string => isTypedId("thr", value);
