// The curated icons a Page draws with `<pill-icon name="...">`: Pill's own icon system, one line and one solid pill, in
// the text colour. No other icon, no emoji, no external picture.
//
// Two lists, never one. The 27 of `ICON_NAMES` are also the only icons a Page's sidebar row, its picker and its badge
// take. The 54 kit 3 adds (signs, states, actions) are drawn inside a Page alone: a chevron is no Page's identity.

// ---- Written by assets/brand/icon-system/tools/build.mjs --sprite, from its `views` and `views_kit` maps. Never edited here.
/** The sprite's symbol for each name a Page's row may take: what the app itself draws (`ViewIcon`). */
export const ICON_SYMBOLS: Readonly<Record<string, string>> = {
  "layout-dashboard": "i-overview",
  "bar-chart": "i-chart",
  table: "i-tbl",
  kanban: "i-kanban",
  inbox: "h-inbox",
  bug: "i-bug",
  "git-pull-request": "i-pr",
  wallet: "i-wallet",
  calendar: "i-cal",
  "check-square": "i-allow",
  terminal: "i-term",
  activity: "i-pulse",
  database: "i-database",
  layers: "i-layers",
  sliders: "i-gear",
  compass: "i-compass",
  "file-text": "i-doc",
  clock: "i-clock",
  tag: "i-tag",
  bookmark: "i-bookmark",
  search: "i-search",
  folder: "i-folder",
  globe: "i-globe",
  users: "i-users",
  "book-open": "i-book",
  shield: "i-shield",
  message: "i-bubble",
};

/** The sprite's symbol for each name `<pill-icon>` alone draws, beside those. */
export const KIT_ICON_SYMBOLS: Readonly<Record<string, string>> = {
  "git-merge": "i-pr-merged",
  "git-pr-draft": "i-pr-draft",
  "git-pr-closed": "i-pr-closed",
  "git-branch": "i-git",
  "git-commit": "i-commit",
  "git-fork": "i-fork",
  diff: "i-diff",
  check: "i-check",
  "check-circle": "i-ok",
  "alert-circle": "i-fault",
  "alert-triangle": "i-warn",
  "minus-circle": "i-fail",
  info: "i-tip",
  loader: "i-ring",
  skip: "i-skip",
  pause: "i-pause",
  stop: "i-stop",
  x: "i-x",
  plus: "i-plus",
  minus: "i-minus",
  more: "i-more",
  "chevron-down": "i-down",
  "chevron-up": "i-upc",
  "chevron-right": "i-chev",
  "chevron-left": "i-back",
  "arrow-up": "i-up",
  "arrow-down": "i-arrow-d",
  "arrow-right": "i-go",
  "external-link": "i-open",
  expand: "i-full",
  collapse: "i-small",
  refresh: "i-loop",
  filter: "i-filter",
  edit: "i-edit",
  copy: "i-copy",
  link: "i-link",
  pin: "i-pin",
  trash: "i-trash",
  download: "i-dl",
  upload: "i-upl",
  send: "i-send",
  reply: "i-reply",
  play: "i-play",
  eye: "i-eye",
  lock: "i-lock",
  star: "i-star",
  user: "i-user",
  agent: "i-models",
  bell: "i-bell",
  bolt: "i-bolt",
  flag: "i-flag",
  code: "i-code",
  server: "i-server",
  box: "i-box",
};

/** Each icon's body, the row's first, its symbol's at rest: a View's frame has no sprite to read (the element supplies the <svg>). */
export const ICONS: Record<string, string> = {
  "layout-dashboard": '<rect x="4" y="4" width="16" height="16" rx="4.5"/><rect fill="currentColor" stroke="none" x="7" y="7.5" width="8" height="4" rx="2"/><path d="M8 15.5h8"/>',
  "bar-chart": '<path d="M5 20v-6M19 20v-9"/><rect fill="currentColor" stroke="none" x="10" y="4" width="4" height="17" rx="2"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="4"/><path d="M3 9.5h18M9.5 9.5V20"/><rect fill="currentColor" stroke="none" x="12" y="12.75" width="6.5" height="4" rx="2"/>',
  kanban: '<rect x="3" y="4" width="18" height="16" rx="4"/><path d="M7 8.5v6M17 8.5v3"/><rect fill="currentColor" stroke="none" x="10" y="7.5" width="4" height="9" rx="2"/>',
  inbox: '<g fill="currentColor" stroke="none"><path d="M3 12A3 3 0 0 1 9 12V24H12.3A4.5 4.5 0 0 1 16.3 26.5L16.9 27.7A4.2 4.2 0 0 0 20.65 30H27.35A4.2 4.2 0 0 0 31.1 27.7L31.7 26.5A4.5 4.5 0 0 1 35.7 24H39V12A3 3 0 0 1 45 12V33A12 12 0 0 1 33 45H15A12 12 0 0 1 3 33Z"/></g><rect fill="currentColor" stroke="none" x="12" y="6" width="24" height="12" rx="6"/>',
  bug: '<path d="M8.5 6a3.5 3.5 0 0 1 7 0M9.5 11 5.5 7M14.5 11l4-4M9 14.5H3.5M20.5 14.5H15M9.5 18l-3.5 3.5M14.5 18l3.5 3.5"/><rect fill="currentColor" stroke="none" x="8.5" y="8.5" width="7" height="13" rx="3.5"/>',
  "git-pull-request": '<circle cx="6" cy="5.75" r="2.75"/><path d="M6 8.5v12.5M11.5 5.75H15a3 3 0 0 1 3 3V14M14.25 3 11.5 5.75l2.75 2.75"/><rect fill="currentColor" stroke="none" x="16" y="13" width="4" height="8" rx="2"/>',
  wallet: '<path d="M17.5 8V6.5a3 3 0 0 0-3-3H6a3 3 0 0 0-3 3V11"/><rect x="3" y="8" width="18" height="12.5" rx="3.5"/><rect fill="currentColor" stroke="none" x="14" y="12.25" width="8" height="4" rx="2"/>',
  calendar: '<rect x="4" y="5" width="16" height="15.5" rx="4"/><path d="M4 10h16M8.5 2.75v4M15.5 2.75v4"/><rect fill="currentColor" stroke="none" x="9.5" y="13" width="8" height="4" rx="2"/>',
  "check-square": '<rect x="4" y="4" width="16" height="16" rx="4.5"/><path d="m8 11.35 2.75 2.75"/><path fill="currentColor" stroke="none" d="M12.16 15.51a2 2 0 0 1-2.83-2.83l4.25 -4.25a2 2 0 0 1 2.83 2.83Z"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="4"/><path d="m7.5 9 3 3-3 3"/><rect fill="currentColor" stroke="none" x="13.5" y="8" width="4" height="8" rx="2"/>',
  activity: '<path d="M2.5 12L4.86 12A1 1 0 0 0 5.77 11.42L8.3 6A0.6 0.6 0 0 1 9.43 6.1L12.52 17.68A0.6 0.6 0 0 0 13.66 17.74L15.8 12"/><rect fill="currentColor" stroke="none" x="14" y="10" width="8" height="4" rx="2"/>',
  database: '<path d="M5 11.5V17c0 1.93 3.13 3.5 7 3.5s7-1.57 7-3.5v-5.5"/><path d="M5 11.5c0 1.93 3.13 3.5 7 3.5s7-1.57 7-3.5"/><rect fill="currentColor" stroke="none" x="4" y="2.5" width="16" height="6" rx="3"/>',
  layers: '<path d="M9 3h6M6.5 6.75h11"/><rect x="4" y="10.5" width="16" height="10" rx="3"/><rect fill="currentColor" stroke="none" x="8" y="13.5" width="8" height="4" rx="2"/>',
  sliders: '<path d="M3 7h7.5M19.5 7H21M3 17h2.5M10.5 17H21"/><circle cx="8" cy="17" r="2.5"/><rect fill="currentColor" stroke="none" x="13" y="3" width="4" height="8" rx="2"/>',
  compass: '<circle cx="12" cy="12" r="8.5"/><path fill="currentColor" stroke="none" d="M10.71 16.11A2 2 0 0 1 7.89 13.29L13.29 7.89A2 2 0 0 1 16.11 10.71Z"/>',
  "file-text": '<path d="M8 3.5h4.76a3 3 0 0 1 2.12.88l3.24 3.24A3 3 0 0 1 19 9.74V17.5a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3v-11a3 3 0 0 1 3-3Z"/><rect fill="currentColor" stroke="none" x="8" y="9.5" width="8" height="4" rx="2"/><path d="M9 16.5h3.5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><rect fill="currentColor" stroke="none" x="10" y="6" width="4" height="8" rx="2"/><path d="M13 13h3"/>',
  tag: '<path d="M3.5 12.2V6.5a3 3 0 0 1 3-3h5.7a3 3 0 0 1 2.12.88l5.8 5.8a3 3 0 0 1 0 4.24l-5.7 5.7a3 3 0 0 1-4.24 0l-5.8-5.8a3 3 0 0 1-.88-2.12Z"/><path fill="currentColor" stroke="none" d="M7.59 10.41A2 2 0 0 1 10.41 7.59L13.61 10.79A2 2 0 0 1 10.79 13.61Z"/>',
  bookmark: '<path d="M6 6.5A3.5 3.5 0 0 1 9.5 3h5A3.5 3.5 0 0 1 18 6.5v13.2a1 1 0 0 1-1.6.8L12 17.2l-4.4 3.3a1 1 0 0 1-1.6-.8Z"/><rect fill="currentColor" stroke="none" x="10" y="6" width="4" height="8" rx="2"/>',
  search: '<circle cx="9.5" cy="9.5" r="6.5"/><path fill="currentColor" stroke="none" d="M15.89 18.71a2 2 0 0 1 2.82-2.82l2.2 2.2a2 2 0 0 1-2.82 2.82Z"/>',
  folder: '<path d="M3 7.5a3 3 0 0 1 3-3h2.9a3 3 0 0 1 2.12.88L12.14 6.5H18a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z"/><rect fill="currentColor" stroke="none" x="10" y="12.5" width="8" height="4" rx="2"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5c-2.5 2.3-3.75 5.2-3.75 8.5s1.25 6.2 3.75 8.5c2.5-2.3 3.75-5.2 3.75-8.5S14.5 5.8 12 3.5Z"/><rect fill="currentColor" stroke="none" x="3.5" y="10" width="17" height="4" rx="2"/>',
  users: '<circle cx="9" cy="8" r="4"/><path d="M16 4.4a4 4 0 0 1 0 7.2M18 16.5h1.25a1.75 1.75 0 0 1 0 3.5H18"/><rect fill="currentColor" stroke="none" x="3" y="15.5" width="12" height="5.5" rx="2.75"/>',
  "book-open": '<path d="M19 15.5v-11A1.5 1.5 0 0 0 17.5 3H8a3 3 0 0 0-3 3v12a2.5 2.5 0 0 1 2.5-2.5Z"/><path d="M5 18a2.5 2.5 0 0 0 2.5 2.5H19"/><rect fill="currentColor" stroke="none" x="8" y="7" width="8" height="4" rx="2"/>',
  shield: '<path d="M10.95 3.2a3 3 0 0 1 2.1 0l5 1.85A3 3 0 0 1 20 7.86V12c0 4.2-2.8 7.3-6.9 9a2.9 2.9 0 0 1-2.2 0C6.8 19.3 4 16.2 4 12V7.86a3 3 0 0 1 1.95-2.81Z"/><rect fill="currentColor" stroke="none" x="10" y="7.5" width="4" height="8" rx="2"/>',
  message: '<path d="M9 4h6a6 6 0 0 1 6 6v1a6 6 0 0 1-6 6H9.5L5.7 20.1A.7.7 0 0 1 4.5 19.6V15a6 6 0 0 1-1.5-4v-1A6 6 0 0 1 9 4Z"/><rect fill="currentColor" stroke="none" x="8" y="8.5" width="8" height="4" rx="2"/>',
  "git-merge": '<circle cx="6" cy="5.75" r="2.75"/><path d="M6 8.5v12.5M6 9a8 8 0 0 0 8 8h2.5"/><rect fill="currentColor" stroke="none" x="16" y="13" width="4" height="8" rx="2"/>',
  "git-pr-draft": '<circle cx="6" cy="5.75" r="2.75"/><path d="M6 8.5v12.5"/><path d="M18 4.5h.01M18 9h.01" stroke-width="2.5"/><rect fill="currentColor" stroke="none" x="16" y="13" width="4" height="8" rx="2"/>',
  "git-pr-closed": '<circle cx="6" cy="5.75" r="2.75"/><path d="M6 8.5v12.5M15.5 3.5l5 5M20.5 3.5l-5 5"/><rect fill="currentColor" stroke="none" x="16" y="13" width="4" height="8" rx="2"/>',
  "git-branch": '<circle cx="17.5" cy="6" r="2.75"/><path d="M17.5 8.75V10a5 5 0 0 1-5 5H7"/><rect fill="currentColor" stroke="none" x="4" y="3" width="4" height="18" rx="2"/>',
  "git-commit": '<circle cx="12" cy="12" r="6"/><path d="M2 12h4M18 12h4"/><rect fill="currentColor" stroke="none" x="10" y="9" width="4" height="6" rx="2"/>',
  "git-fork": '<path d="M9 12h1.5a3 3 0 0 0 3-3 3 3 0 0 1 3-3H21M9 12h1.5a3 3 0 0 1 3 3 3 3 0 0 0 3 3H21"/><rect fill="currentColor" stroke="none" x="2.5" y="10" width="8" height="4" rx="2"/>',
  diff: '<path d="M12 3v9M7.5 7.5h9"/><rect fill="currentColor" stroke="none" x="7.5" y="16.5" width="9" height="4" rx="2"/>',
  check: '<path d="m5.5 12.5 4.25 4.25L18.5 8" stroke-width="2.5"/>',
  "check-circle": '<circle cx="12" cy="12" r="8.75"/><path d="m8 11.75 2.75 2.75"/><path fill="currentColor" stroke="none" d="M12.16 15.91a2 2 0 0 1-2.83-2.83l3.9-3.9a2 2 0 0 1 2.83 2.83Z"/>',
  "alert-circle": '<circle cx="12" cy="12" r="8.75"/><path d="M12 17.25h.01" stroke-width="2.5"/><rect fill="currentColor" stroke="none" x="10" y="6" width="4" height="8" rx="2"/>',
  "alert-triangle": '<path d="M9.82 5.61A2.5 2.5 0 0 1 14.18 5.61L20.42 16.78A2.5 2.5 0 0 1 18.24 20.5L5.76 20.5A2.5 2.5 0 0 1 3.58 16.78Z"/><rect fill="currentColor" stroke="none" x="10" y="10" width="4" height="7" rx="2"/>',
  "minus-circle": '<circle cx="12" cy="12" r="8.75"/><rect fill="currentColor" stroke="none" x="7" y="10" width="10" height="4" rx="2"/>',
  info: '<circle cx="12" cy="12" r="8.75"/><path d="M12 6.75h.01" stroke-width="2.5"/><rect fill="currentColor" stroke="none" x="10" y="10" width="4" height="8" rx="2"/>',
  loader: '<path d="M11.3 4.03a8 8 0 1 0 8.67 8.67"/><path fill="currentColor" stroke="none" d="M14.83 6.34A2 2 0 0 1 17.65 3.52L20.48 6.35A2 2 0 0 1 17.66 9.17Z"/>',
  skip: '<path d="m7 6.5 5.5 5.5L7 17.5M17 6.5v11"/>',
  pause: '<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="2.5"/>',
  stop: '<path d="M8.5 5.5h7a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-7a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3Z" stroke-width="2.5"/>',
  x: '<path d="m6.5 6.5 11 11M17.5 6.5l-11 11" stroke-width="2.5"/>',
  plus: '<path d="M12 5v14M5 12h14" stroke-width="2.5"/>',
  minus: '<path d="M5 12h14" stroke-width="2.5"/>',
  more: '<path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="3"/>',
  "chevron-down": '<path d="m6.5 9.5 5.5 5.5 5.5-5.5"/>',
  "chevron-up": '<path d="m6.5 14.5 5.5-5.5 5.5 5.5"/>',
  "chevron-right": '<path d="m9.5 6.5 5.5 5.5-5.5 5.5"/>',
  "chevron-left": '<path d="M14.5 5.5 8 12l6.5 6.5"/>',
  "arrow-up": '<path d="M12 19.5v-15M5.5 11 12 4.5l6.5 6.5"/>',
  "arrow-down": '<path d="M12 4.5v15M5.5 13l6.5 6.5 6.5-6.5"/>',
  "arrow-right": '<path d="M4.5 12h15M13 5.5l6.5 6.5-6.5 6.5"/>',
  "external-link": '<path d="M14 4h6v6M20 4l-8.5 8.5M19 14.5v2A3.5 3.5 0 0 1 15.5 20h-8A3.5 3.5 0 0 1 4 16.5v-8A3.5 3.5 0 0 1 7.5 5h2"/>',
  expand: '<path d="M9 4H7a3 3 0 0 0-3 3v2M15 4h2a3 3 0 0 1 3 3v2M9 20H7a3 3 0 0 1-3-3v-2M15 20h2a3 3 0 0 0 3-3v-2"/>',
  collapse: '<path d="M9 4v2a3 3 0 0 1-3 3H4M15 4v2a3 3 0 0 0 3 3h2M9 20v-2a3 3 0 0 0-3-3H4M15 20v-2a3 3 0 0 1 3-3h2"/>',
  refresh: '<path d="M4 11v-1a4.5 4.5 0 0 1 4.5-4.5H20M17 2.5l3 3-3 3M20 13v1a4.5 4.5 0 0 1-4.5 4.5H4M7 21.5l-3-3 3-3"/><rect fill="currentColor" stroke="none" x="8" y="10" width="8" height="4" rx="2"/>',
  filter: '<path d="M3.5 6h17M6.5 11.5h11"/><rect fill="currentColor" stroke="none" x="8" y="15.5" width="8" height="4" rx="2"/>',
  edit: '<path d="M8.6 15.4 5 19M13.5 20h7"/><path fill="currentColor" stroke="none" d="M10.37 17.17A2.5 2.5 0 0 1 6.83 13.63L16.03 4.43A2.5 2.5 0 0 1 19.57 7.97Z"/>',
  copy: '<path d="M16 8V6a3 3 0 0 0-3-3H6a3 3 0 0 0-3 3v7a3 3 0 0 0 3 3h2"/><rect x="8" y="8" width="13" height="13" rx="3.5"/><rect fill="currentColor" stroke="none" x="10.5" y="12.5" width="8" height="4" rx="2"/>',
  link: '<path d="M9 17H7A5 5 0 0 1 7 7h2M15 7h2a5 5 0 0 1 0 10h-2"/><rect fill="currentColor" stroke="none" x="8" y="10" width="8" height="4" rx="2"/>',
  pin: '<path d="M9.5 5v5.2l-3 3v1.3h11v-1.3l-3-3V5Z"/><path d="M12 14.5v7"/><rect fill="currentColor" stroke="none" x="7" y="2.5" width="10" height="4" rx="2"/>',
  trash: '<path d="M9.5 6V4.5a2 2 0 0 1 2-2h1a2 2 0 0 1 2 2V6"/><path d="M5.5 11.5v6A3.5 3.5 0 0 0 9 21h6a3.5 3.5 0 0 0 3.5-3.5v-6"/><path d="M10 13v4M14 13v4"/><rect fill="currentColor" stroke="none" x="3" y="5" width="18" height="4" rx="2"/>',
  download: '<rect fill="currentColor" stroke="none" x="10" y="2.5" width="4" height="8" rx="2"/><path d="m6 10.5 4.6 4.6a2 2 0 0 0 2.8 0L18 10.5M5 20.5h14"/>',
  upload: '<path d="m6 8.5 4.6-4.6a2 2 0 0 1 2.8 0L18 8.5M5 20.5h14"/><rect fill="currentColor" stroke="none" x="10" y="8.5" width="4" height="8" rx="2"/>',
  send: '<path d="m5.5 10 5.1-5.1a2 2 0 0 1 2.8 0L18.5 10"/><rect fill="currentColor" stroke="none" x="10" y="9.5" width="4" height="11" rx="2"/>',
  reply: '<path d="M9 4.5 4.9 8.6a2 2 0 0 0 0 2.8L9 15.5M16 10a4.5 4.5 0 0 1 4.5 4.5V20"/><rect fill="currentColor" stroke="none" x="9.5" y="8" width="8" height="4" rx="2"/>',
  play: '<path d="M7.02 4.65 19.6 11.15a1 1 0 0 1 0 1.7L7.02 19.35Z"/><rect fill="currentColor" stroke="none" x="4.5" y="3.5" width="4" height="17" rx="2"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><rect fill="currentColor" stroke="none" x="10" y="8.5" width="4" height="7" rx="2"/>',
  lock: '<path d="M7.5 10V7.5a4.5 4.5 0 0 1 9 0V10"/><path d="M5 10h14v4a7 7 0 0 1-14 0Z"/><rect fill="currentColor" stroke="none" x="10" y="12.5" width="4" height="6" rx="2"/>',
  star: '<path d="M11.14 4.22A1 1 0 0 1 12.86 4.22L15.18 8.09A0.5 0.5 0 0 0 15.5 8.32L19.89 9.33A1 1 0 0 1 20.42 10.96L17.46 14.37A0.5 0.5 0 0 0 17.34 14.74L17.73 19.23A1 1 0 0 1 16.35 20.24L12.2 18.48A0.5 0.5 0 0 0 11.8 18.48L7.65 20.24A1 1 0 0 1 6.27 19.23L6.66 14.74A0.5 0.5 0 0 0 6.54 14.37L3.58 10.96A1 1 0 0 1 4.11 9.33L8.5 8.32A0.5 0.5 0 0 0 8.82 8.09Z"/><rect fill="currentColor" stroke="none" x="10" y="9.8" width="4" height="6" rx="2"/>',
  user: '<circle cx="12" cy="8" r="4.5"/><rect fill="currentColor" stroke="none" x="6" y="15.5" width="12" height="5.5" rx="2.75"/>',
  agent: '<rect x="5.5" y="5.5" width="13" height="13" rx="3.5"/><path d="M9.5 2.75V5.5M14.5 2.75V5.5M9.5 18.5v2.75M14.5 18.5v2.75M2.75 9.5H5.5M2.75 14.5H5.5M18.5 9.5h2.75M18.5 14.5h2.75"/><rect fill="currentColor" stroke="none" x="10" y="8" width="4" height="8" rx="2"/>',
  bell: '<path d="M6.5 8.5a5.5 5.5 0 0 1 11 0v2.3l1.77 2.55A1.05 1.05 0 0 1 18.4 15H5.6a1.05 1.05 0 0 1-.87-1.65L6.5 10.8Z"/><rect fill="currentColor" stroke="none" x="8" y="17.5" width="8" height="4" rx="2"/>',
  bolt: '<path d="M14 3 8 11M16 13l-6 8"/><rect fill="currentColor" stroke="none" x="7" y="10" width="10" height="4" rx="2"/>',
  flag: '<path d="M6 5L17.63 5A1 1 0 0 1 18.46 6.55L16.68 9.22A0.5 0.5 0 0 0 16.68 9.78L18.46 12.45A1 1 0 0 1 17.63 14L6 14Z"/><rect fill="currentColor" stroke="none" x="4" y="3" width="4" height="18" rx="2"/>',
  code: '<path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5"/>',
  server: '<rect fill="currentColor" stroke="none" x="3" y="3.5" width="18" height="7" rx="3.5"/><rect x="4" y="13.5" width="16" height="7" rx="2.5"/><path d="M8 17h1.5"/>',
  box: '<path d="M10.79 2.97A2.5 2.5 0 0 1 13.21 2.97L19.21 6.29A2.5 2.5 0 0 1 20.5 8.47L20.5 15.53A2.5 2.5 0 0 1 19.21 17.71L13.21 21.03A2.5 2.5 0 0 1 10.79 21.03L4.79 17.71A2.5 2.5 0 0 1 3.5 15.53L3.5 8.47A2.5 2.5 0 0 1 4.79 6.29Z"/><path d="M4.2 7.6 12 12l7.8-4.4"/><rect fill="currentColor" stroke="none" x="10" y="11" width="4" height="10" rx="2"/>',
};

/** The grid of an icon that is not on 24: Pill's own marks are drawn on 48. */
export const ICON_BOXES: Record<string, string> = {
  inbox: "0 0 48 48",
};
// ---- End of what build.mjs writes.

/** The icons a Page's row, its picker and its badge take. */
export const ICON_NAMES: readonly string[] = Object.freeze(Object.keys(ICON_SYMBOLS));

/** Every icon `<pill-icon>` draws inside a Page: those, then kit 3's (`pill.icons`). */
export const KIT_ICON_NAMES: readonly string[] = Object.freeze(Object.keys(ICONS));

/**
 * Defines `<pill-icon>` in the frame it runs in. Runs inside the Page's frame (serialized into the bootstrap), so it
 * names nothing outside itself. An unknown name draws nothing and says so once on the console.
 */
export function defineIcons(icons: Record<string, string>, win: typeof globalThis = globalThis, boxes: Record<string, string> = {}): void {
  const ce = (win as unknown as { customElements?: CustomElementRegistry }).customElements;
  const Base = (win as unknown as { HTMLElement?: typeof HTMLElement }).HTMLElement;
  if (!ce || !Base || ce.get("pill-icon")) return;
  const warned = new Set<string>();
  const NS = "http://www.w3.org/2000/svg";
  const draw = (el: HTMLElement) => {
    const name = el.getAttribute("name") || "";
    const body = Object.prototype.hasOwnProperty.call(icons, name) ? icons[name] : undefined;
    el.setAttribute("aria-hidden", el.hasAttribute("label") ? "false" : "true");
    if (el.hasAttribute("label")) {
      el.setAttribute("role", "img");
      el.setAttribute("aria-label", el.getAttribute("label") || "");
    }
    if (body === undefined) {
      el.textContent = "";
      if (!warned.has(name)) {
        warned.add(name);
        console.warn(`pill-icon: no icon named "${name}". Icons: ${Object.keys(icons).join(", ")}`);
      }
      return;
    }
    // The bodies are the kit's own constants, never the Page's words.
    el.innerHTML = `<svg xmlns="${NS}" viewBox="${boxes[name] || "0 0 24 24"}" focusable="false">${body}</svg>`;
  };
  class PillIcon extends Base {
    static get observedAttributes() {
      return ["name", "label"];
    }
    connectedCallback() {
      draw(this);
    }
    attributeChangedCallback() {
      if (this.isConnected) draw(this);
    }
  }
  ce.define("pill-icon", PillIcon);
}
