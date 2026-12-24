// The PDF editor's glyphs: drawn in place (the surface can be mounted where the app's sprite isn't), 20 units square,
// one stroke weight, `currentColor`, hidden from screen readers (every control carries its own name).

import type { JSX } from "@solidjs/web";

const PATHS: Readonly<Record<string, string>> = {
  edit: "M4 16l1-4 8.5-8.5a1.4 1.4 0 0 1 2 0l1 1a1.4 1.4 0 0 1 0 2L8 15l-4 1z M12 5l3 3",
  select: "M5 3l10 6-4.5 1.2L13 15l-1.8 1-2.4-4.6L5 14z",
  mark: "M4 15h12 M6 12l6-8 3 2-6 8H6z",
  draw: "M3 15c3-6 5 2 8-3s3-6 6-5 M14 3l3 3",
  text: "M4 5V4h12v1 M10 4v12 M7.5 16h5",
  note: "M4 4h12v9h-5l-4 3v-3H4z",
  stamp: "M7 4h6l-1 6h3v3H5v-3h3z M4 16h12",
  sign: "M3 14c2-4 3-8 4-8s0 8 2 8 2-4 3-4 1 3 2 3 2-1 3-1 M3 17h14",
  form: "M3 5h14v4H3z M3 12h14v4H3z M6 7h2 M6 14h2",
  redact: "M3 6h14v8H3z M6 9h8 M6 11h5",
  pages: "M6 3h8v11H6z M3 6v11h8",
  undo: "M7 5L3 9l4 4 M3 9h9a5 5 0 0 1 0 10h-2",
  redo: "M13 5l4 4-4 4 M17 9H8a5 5 0 0 0 0 10h2",
  close: "M5 5l10 10 M15 5L5 15",
  trash: "M4 6h12 M8 6V4h4v2 M6 6l1 11h6l1-11",
  rotl: "M4 9a6 6 0 1 1 2 5 M4 4v5h5",
  rotr: "M16 9a6 6 0 1 0-2 5 M16 4v5h-5",
  up: "M10 4v12 M5 9l5-5 5 5",
  down: "M10 4v12 M5 11l5 5 5-5",
  copy: "M7 7h9v9H7z M4 13V4h9",
  plus: "M10 4v12 M4 10h12",
  highlight: "M4 16h12 M6 13l6-9 3 2-6 9H6z",
  underline: "M6 3v6a4 4 0 0 0 8 0V3 M4 17h12",
  strike: "M4 10h12 M13.5 6.5C13 5 11.7 4 10 4 7.8 4 6.5 5.2 6.5 6.8 M6.5 13.2C7 15 8.3 16 10 16c2.2 0 3.5-1.2 3.5-2.8",
  ink: "M3 14c3-6 5 2 8-3s3-6 6-5",
  rect: "M4 5h12v10H4z",
  arrow: "M4 16L16 4 M9 4h7v7",
  "align-left": "M3 5h14 M3 9h9 M3 13h14 M3 17h9",
  "align-center": "M3 5h14 M5.5 9h9 M3 13h14 M5.5 17h9",
  "align-right": "M3 5h14 M8 9h9 M3 13h14 M8 17h9",
  minus: "M4 10h12",
  "page-add": "M5 3h7l3 3v11H5z M12 3v3h3 M10 9v6 M7 12h6",
  discard: "M10 3a7 7 0 1 1 0 14 7 7 0 0 1 0-14z M7.5 7.5l5 5 M12.5 7.5l-5 5",
  caret: "M7 9l3 3 3-3",
  grip: "M6 7h8 M6 10h8 M6 13h8",
  tick: "M5 10.5l3 3 7-7",
  extract: "M5 3h7l3 3v11H5z M12 3v3h3 M10 15V9 M7.5 11.5L10 9l2.5 2.5",
  thumbs: "M3 4h14v12H3z M8 4v12 M4.8 7h1.4 M4.8 10h1.4 M4.8 13h1.4",
  prev: "M5 12.5l5-5 5 5",
  next: "M5 7.5l5 5 5-5",
  marker: "M3 17h6 M5.5 14.5l-1-3L12 4l4 4-7.5 7.5z M10.5 6l3.5 3.5",
  preview: "M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5z M10 8a2 2 0 1 1 0 4 2 2 0 0 1 0-4z",
};

export function PdfIcon(props: { name: keyof typeof PATHS | string }): JSX.Element {
  return (
    <svg class="pdfe-ic" viewBox="0 0 20 20" aria-hidden="true">
      <path d={PATHS[props.name] ?? ""} />
    </svg>
  );
}
