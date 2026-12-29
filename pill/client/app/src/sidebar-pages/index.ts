// Sidebar Pages (S3): the runtime a Page runs in, for the shell to mount (S4). Nothing is drawn by importing it.
// Spec: wiki `architecture/sidebar-pages`.

import kitCss from "./kit.css?raw";

export { kitCss };
export { KIT_VERSION, KIT_LEAST, CALLS, FEEDS, AUTH_KINDS, LS_PREFIX, LS_BYTES_MOST, LS_KEY_MOST, LS_VALUE_MOST, LS_KEYS_MOST, LS_FLUSH_MS } from "./types";
export type { AuthKind, AuthScope, AuthStatus, AuthConnectOpts, AuthScopeOpts, DiscussBrief, HostApi, ThemeState, Fault, PageError, Picked, Mode, Frame, Pointer, CallName, FeedName, StoreSetOpts, StoreScope, StoreScopeOpts, StoreChange, LsOp, HelloMessage, FrameMessage, HostMessage } from "./types";
export { mountPage, assemble, cspFor, stampScripts, lsSnapshot, CSP_INLINE_ONLY, SANDBOX, REFERRER } from "./sandbox";
export type { MountOpts, PageMount, Env } from "./sandbox";
export { Bridge, READY_MS, COALESCE_MS, MAX_FEEDS, ROUTE_KEYS_MOST, CSV_ROWS_MOST, PAGE_AUTH_UNSUPPORTED, mint, toCsv, csvCell, safeCsvFilename, sanitizeAuthStatus, httpsUrl } from "./bridge";
export { createHostAuth, domSheet, bundleOf, scopeWords, AUTH_COPY, AUTH_FIELDS, AUTH_SHEET_CSS } from "./auth-sheet";
export type { AuthClient, AuthBundle, AuthField, HostAuthDeps, Present, SheetRequest } from "./auth-sheet";
export type { PortLike } from "./bridge";
export { BundleCache, idbStore, memoryStore, sha256Hex, BUNDLE_MOST } from "./cache";
export { lintPage, kitNeeded, RULES, RULE_IDS } from "./lint";
export type { Finding, Rule } from "./lint";
export { ICONS, ICON_NAMES, KIT_ICON_NAMES } from "./icons";
export { TOKEN_NAMES, PUSHED_TOKENS, tokensFor } from "./tokens";
export { makeCharts } from "./charts";
export type { ChartSpec, Charts } from "./charts";
export { makeUi } from "./ui";
