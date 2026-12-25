// A path cut in the middle (UNIFIED_SPEC 5.1 and 7.6; A22): one line, its start gives way and its last part stays
// whole, since the end of a path is what tells one from another. One part for Files (its rows, Go to file, the trouble
// rows) and for Settings (a skill's path, Places' long folder paths), drawn as the lab draws it
// (`lab/public/files/files.js:99-104`, `files.css:14-30`). Its few rules are written on the part itself, so it reads the
// same wherever it is called with no stylesheet of its own to load; Files' sheet only adds to them (`.u-mid-h`,
// `.u-mid-t` in `design/files-explorer.css`).
//
// A path reads left to right on any page (`dir="ltr"`), its parts in their order; the part stands where its line starts.
//
// `MidPath` draws a path that is read, its whole path as its title. In a cell or a row it shrinks with what holds it:
// give that holder `min-width: 0`.

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { plainPath } from "./explorer";

/**
 * A path split where it is cut: `head` gives way, `tail` stays whole. The tail is the last part with the separator
 * before it (`/Users/me/skills` + `/deploy`); a trailing separator stays with it. A path of one part is all tail.
 */
export function midSplit(path: string | null | undefined): { head: string; tail: string } {
  const s = String(path ?? "");
  const bare = s.replace(/[\\/]+$/, "");
  const i = Math.max(bare.lastIndexOf("/"), bare.lastIndexOf("\\"));
  if (i <= 0) return { head: "", tail: s };
  return { head: s.slice(0, i), tail: s.slice(i) };
}

const WRAP: JSX.CSSProperties = { display: "inline-flex", "min-width": "0", "max-width": "100%", "vertical-align": "bottom" };
const HEAD: JSX.CSSProperties = { flex: "0 1 auto", "min-width": "0", overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" };
const TAIL: JSX.CSSProperties = { flex: "none", "white-space": "nowrap" };

/** A path, read: cut in the middle where it does not fit, the whole path as its title. */
export function MidPath(props: { path: string; class?: string; "aria-hidden"?: boolean }): JSX.Element {
  const plain = () => plainPath(String(props.path ?? ""));
  const cut = () => midSplit(plain());
  return (
    <span
      class={props.class ? `u-mid ${props.class}` : "u-mid"}
      dir="ltr"
      style={WRAP}
      title={plain() || undefined}
      aria-hidden={props["aria-hidden"] ? "true" : undefined}
    >
      <Show when={cut().head}>
        <span class="u-mid-h" style={HEAD}>
          {cut().head}
        </span>
      </Show>
      <span class="u-mid-t" style={TAIL}>
        {cut().tail}
      </span>
    </span>
  );
}
