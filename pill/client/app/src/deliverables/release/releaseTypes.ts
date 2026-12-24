// A release deliverable (NI-P2, `application/vnd.pill.release+json`): the snapshot the hub keeps of one published build
// (AppDrop's `app_build` now, a web deploy's `web_deploy` with NI-W1), one revision per build. Read here, fail-closed:
// a payload this file does not fully trust draws no card at all, and a part of it that is not trusted (an icon that is
// not a PNG, a label that is too long) is dropped alone. The only link ever drawn is the one rebuilt from the drop's id
// (`https://appdrop.app/d/<id>`): never a manage or claim link, a fragment, a query, or another host's. Pure: no page,
// no Solid, so the tests read it as it is.

/** The media type the hub keeps a release snapshot under. */
export const RELEASE_MEDIA_TYPE = "application/vnd.pill.release+json";

/** Whether a media type (parameters and case aside) is a release snapshot's. */
export function isReleaseMediaType(mime: string | null | undefined): boolean {
  return (mime ?? "").split(";")[0]!.trim().toLowerCase() === RELEASE_MEDIA_TYPE;
}

/** Whether a deliverable (or a pin of one) is a release: its media type says so. */
export function isReleaseDeliverable(d: { media_type?: string | null } | null | undefined): boolean {
  return !!d && isReleaseMediaType(d.media_type);
}

export type AppPlatform = "ios" | "android" | "macos";

/** One build of an app shared as an AppDrop link (`kind: "app_build"`), as the hub snapshots it. */
export interface AppBuildReleaseV1 {
  schema: 1;
  kind: "app_build";
  provider: "appdrop";
  provider_name: string;
  drop_id: string;
  /** Always `https://appdrop.app/d/<drop_id>`, rebuilt here from the id. */
  share_url: string;
  name: string;
  bundle_id: string;
  platform: AppPlatform;
  /** `ipa`, `apk`, `aab`, `apks`, `app`, `dmg`, `pkg`, `zip`; shown only, so a kind this file does not know is kept. */
  artifact_type: string;
  /** The build number. */
  version: string;
  /** The marketing version, when the build has one. */
  short_version: string | null;
  /** The link's revision: 1 for its first build. */
  revision: number;
  /** A later build on the same link. */
  updated: boolean;
  size_bytes: number | null;
  has_icon: boolean;
  /** A PNG's base64, checked; null when there is none or it was not one. */
  icon_png_base64: string | null;
  label: string | null;
  /** `visionos` or `macos`: a link's Apple Vision Pro or Mac build beside its own. */
  build: "visionos" | "macos" | null;
  warnings: string[];
  published_at: number | null;
}

/**
 * A web deploy (NI-W1: Vercel, Cloudflare, Netlify, Railway, Fly.io), the same shell's other kind. The contract only:
 * NI-W1 brings its parser and its card, so until then a `web_deploy` payload reads as none (fail-closed).
 */
export interface WebDeployReleaseV1 {
  schema: 1;
  kind: "web_deploy";
  provider: string;
  provider_name: string;
  deploy_id: string;
  /** The deploy's own `https://` address. */
  url: string;
  name: string;
  environment: "production" | "preview" | (string & {});
  branch: string | null;
  commit: string | null;
  revision: number;
  warnings: string[];
  published_at: number | null;
}

export type ReleaseDeliverableV1 = AppBuildReleaseV1 | WebDeployReleaseV1;

/** A drop's id, as AppDrop makes them and the hub keeps them. */
export const DROP_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
/** A drop's share link, whole: nothing before or after it (no `/manage`, `/claim`, `#`, `?`). */
export const APPDROP_SHARE_RE = /^https:\/\/appdrop\.app\/d\/[A-Za-z0-9_-]{4,64}$/;
/** The longest icon read, in base64 characters: the hub's 256 KiB of PNG (349,528 characters) and a little room. */
export const ICON_B64_MOST = 350_000;
/** The shortest icon read: a PNG's signature, its header and its end alone take more. */
const ICON_B64_LEAST = 64;
/** A PNG's eight signature bytes (`\x89PNG\r\n\x1a\n`), as base64 begins them. */
const PNG_B64_HEAD = "iVBORw0KGgo";
const PLATFORMS: readonly AppPlatform[] = ["ios", "android", "macos"];
const WARNINGS_MOST = 8;
const WARNING_MOST = 300;
const LABEL_MOST = 60;
const NAME_MOST = 200;

/** The share link of a drop: the one link a card ever draws, rebuilt from its id. */
export function appdropShareUrl(dropId: string): string {
  return `https://appdrop.app/d/${dropId}`;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** Text with no control characters, trimmed; null for anything else or nothing left. */
function clean(v: unknown, most: number): string | null {
  if (typeof v !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return null;
  return [...t].length > most ? [...t].slice(0, most).join("") : t;
}
const safeUint = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? v : null);

/** An icon's base64, kept only when it is a bounded PNG's; null otherwise (the card then draws its own glyph). */
export function checkedIcon(v: unknown): string | null {
  // At least a whole PNG's signature, header and end (some 90 characters), at most the hub's bound.
  if (typeof v !== "string" || v.length < ICON_B64_LEAST || v.length > ICON_B64_MOST || v.length % 4 !== 0) return null;
  if (!v.startsWith(PNG_B64_HEAD) || !/^[A-Za-z0-9+/]+={0,2}$/.test(v)) return null;
  return v;
}

/**
 * The release a snapshot holds, or null when it is not one this file trusts whole: its JSON (text or parsed), schema 1,
 * an AppDrop `app_build` with a drop id, a share link that is exactly the drop's, a name, a platform and a revision. A
 * part that does not hold (an icon, a label, a warning) is dropped alone.
 */
export function parseReleasePayload(raw: unknown): AppBuildReleaseV1 | null {
  let v: unknown = raw;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
  } else if (raw instanceof Uint8Array) {
    try {
      v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    } catch {
      return null;
    }
  }
  if (!isObj(v) || v.schema !== 1 || v.kind !== "app_build" || v.provider !== "appdrop") return null;
  const dropId = typeof v.drop_id === "string" && DROP_ID_RE.test(v.drop_id) ? v.drop_id : null;
  if (!dropId) return null;
  const share = appdropShareUrl(dropId);
  if (typeof v.share_url !== "string" || !APPDROP_SHARE_RE.test(v.share_url) || v.share_url !== share) return null;
  const name = clean(v.name, NAME_MOST);
  const platform = PLATFORMS.find((p) => p === v.platform);
  const revision = safeUint(v.revision);
  const version = typeof v.version === "number" && Number.isFinite(v.version) ? String(v.version) : clean(v.version, 64);
  if (!name || !platform || !revision || !version) return null;
  const artifact = typeof v.artifact_type === "string" && /^[a-z0-9][a-z0-9-]{0,15}$/.test(v.artifact_type) ? v.artifact_type : "";
  const short = clean(v.short_version, 64);
  const warnings = Array.isArray(v.warnings) ? v.warnings.map((w) => clean(w, WARNING_MOST)).filter((w): w is string => !!w).slice(0, WARNINGS_MOST) : [];
  const icon = checkedIcon(v.icon_png_base64);
  return {
    schema: 1,
    kind: "app_build",
    provider: "appdrop",
    provider_name: clean(v.provider_name, 40) ?? "AppDrop",
    drop_id: dropId,
    share_url: share,
    name,
    bundle_id: clean(v.bundle_id, 255) ?? "",
    platform,
    artifact_type: artifact,
    version,
    short_version: short,
    revision,
    updated: typeof v.updated === "boolean" ? v.updated : revision > 1,
    size_bytes: safeUint(v.size_bytes),
    has_icon: !!icon || v.has_icon === true,
    icon_png_base64: icon,
    label: clean(v.label, LABEL_MOST),
    build: v.build === "visionos" || v.build === "macos" ? v.build : null,
    warnings,
    published_at: safeUint(v.published_at),
  };
}

// ------------------------------------------------------------------------------------------------------- words

/** `iOS`, `Android`, `macOS`. */
export function platformLabel(p: AppPlatform): string {
  return p === "ios" ? "iOS" : p === "android" ? "Android" : "macOS";
}

/** An Apple Vision Pro build: AppDrop says `platform: "ios"` with `build: "visionos"`. */
export function isVisionBuild(r: Pick<AppBuildReleaseV1, "build">): boolean {
  return r.build === "visionos";
}

/** A build's platform as its chip says it: `visionOS` for an Apple Vision Pro build, else its platform's (`iOS`). */
export function releasePlatformLabel(r: Pick<AppBuildReleaseV1, "platform" | "build">): string {
  return isVisionBuild(r) ? "visionOS" : platformLabel(r.platform);
}

/**
 * A build's size as a Files row says it: 1 KB is 1024 bytes, one decimal under 10 and none from 10 (`812 B`, `4.9 MB`,
 * `14 MB`). "" when the size is not known.
 */
export function formatBuildSize(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let u = 0;
  while (v >= 1023.5 && u < units.length - 1) (v /= 1024), u++;
  return `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} ${units[u]}`;
}

/** The version as people read it: `1.2 (42)` with a marketing version, `1.2` when both say the same, else `Build 42`. */
export function versionSummary(r: Pick<AppBuildReleaseV1, "version" | "short_version">): string {
  if (r.short_version && r.short_version !== r.version) return `${r.short_version} (${r.version})`;
  if (r.short_version) return r.short_version;
  return `Build ${r.version}`;
}

/**
 * A release shown on a revision that is no longer its file's head (a thread's card stays on its own build): its share link
 * installs the newest build. `latest` is that build's revision when it is a later one (`Update #N`), else null.
 */
export function liveLinkOf(
  d: { head_revision?: string | null; revision_count: number },
  revision: { id: string } | null | undefined,
  buildRevision: number,
): { superseded: boolean; latest: number | null } {
  const superseded = Boolean(d.head_revision && revision && revision.id !== d.head_revision);
  return { superseded, latest: superseded && d.revision_count > buildRevision ? d.revision_count : null };
}

/** `Build #1` for a link's first build, `Update #N` for each later one. */
export function updateBadgeLabel(revision: number): string {
  return revision > 1 ? `Update #${revision}` : "Build #1";
}

/** A build file's kind as its extension (`.ipa`, `.apk`); "" when unknown. */
export function artifactLabel(type: string): string {
  return type ? `.${type}` : "";
}

/** How a size changed between two builds: `+1.2 MB`, `−340 KB`, `No change`; "" when either size is not known. */
export function sizeDelta(before: number | null, after: number | null): string {
  if (before === null || after === null) return "";
  const d = after - before;
  if (d === 0) return "No change";
  return `${d > 0 ? "+" : "−"}${formatBuildSize(Math.abs(d))}`;
}

/** One line of Compare's ledger: what a field was, what it is, and whether it moved. */
export interface ReleaseDelta {
  key: "version" | "size" | "revision" | "label" | "warnings";
  label: string;
  before: string;
  after: string;
  /** For size: how much it moved. */
  delta?: string;
  changed: boolean;
}

/** The fields Compare sets side by side, previous build first: Version, Size (with its change), Revision, Label, Warnings. */
export function releaseDeltas(before: AppBuildReleaseV1, after: AppBuildReleaseV1): ReleaseDelta[] {
  const size = (r: AppBuildReleaseV1) => formatBuildSize(r.size_bytes) || "Unknown";
  const warn = (r: AppBuildReleaseV1) => (r.warnings.length ? `${r.warnings.length} ${r.warnings.length === 1 ? "warning" : "warnings"}` : "None");
  const rows: ReleaseDelta[] = [
    { key: "version", label: "Version", before: versionSummary(before), after: versionSummary(after), changed: false },
    { key: "size", label: "Size", before: size(before), after: size(after), delta: sizeDelta(before.size_bytes, after.size_bytes), changed: false },
    { key: "revision", label: "Revision", before: updateBadgeLabel(before.revision), after: updateBadgeLabel(after.revision), changed: false },
    { key: "label", label: "Label", before: before.label ?? "None", after: after.label ?? "None", changed: false },
    { key: "warnings", label: "Warnings", before: warn(before), after: warn(after), changed: false },
  ];
  for (const r of rows) r.changed = r.key === "size" ? before.size_bytes !== after.size_bytes : r.before !== r.after;
  return rows;
}

// --------------------------------------------------------------------------------------------- where it installs

/**
 * Where the card offers its install: `mobile` on the iOS or Android app, on a phone's window, or under a finger (an
 * iPad, a touch PWA), where the build installs on the device in hand; `desktop` elsewhere, where a phone scans it.
 */
export function installSurfaceOf(d: { platformKind: string; phone: boolean; coarse: boolean }): "mobile" | "desktop" {
  return d.platformKind === "ios" || d.platformKind === "android" || d.phone || d.coarse ? "mobile" : "desktop";
}

/**
 * Whether this device can install a build of `platform` itself: a phone or tablet build on a mobile surface, unless the
 * app says it is the other system (an Android build on the iOS app), or, in a browser, its own system is known and is
 * the other one (`webOs`; unknown keeps the offer). A Mac build and an Apple Vision Pro build (`build: "visionos"`, though
 * AppDrop says `platform: "ios"`) never install on a phone or tablet.
 */
export function installsHere(
  platform: AppPlatform,
  d: { platformKind: string; surface: "mobile" | "desktop"; webOs?: "ios" | "android" | null; build?: AppBuildReleaseV1["build"] },
): boolean {
  // A Mac build, or an Apple Vision Pro one (`platform: "ios"` too), never installs on a phone or tablet.
  if (d.surface !== "mobile" || platform === "macos" || d.build === "visionos") return false;
  if (d.platformKind === "ios") return platform === "ios";
  if (d.platformKind === "android") return platform === "android";
  if (d.platformKind === "web" && d.webOs) return platform === d.webOs;
  return true;
}

/**
 * A browser's own mobile system, from what it says of itself: `ios` for an iPhone or iPad (an iPad's Safari says it is
 * a Mac, with a touch screen), `android` for Android, null when it is neither or can't be told.
 */
export function webOsOf(nav: { userAgent?: string; platform?: string; maxTouchPoints?: number } | null | undefined): "ios" | "android" | null {
  if (!nav) return null;
  const ua = nav.userAgent ?? "";
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua)) return "ios";
  if (/macintosh/i.test(ua) && (nav.maxTouchPoints ?? 0) > 1) return "ios";
  return null;
}

/** The one-line hint under a build's actions, by its platform: none for iOS, whose first-time setup says more. */
export function platformHint(p: AppPlatform): string {
  return p === "android" ? "Tap to download & install" : p === "macos" ? "Download & open on Mac" : "";
}

/** The hint an Apple Vision Pro build stands under in place of iPhone's setup and relay. */
export const VISION_HINT = "Open the link in Safari on Apple Vision Pro";

/** A build's one-line hint: Apple Vision Pro's for a visionOS build, else its platform's (`platformHint`). */
export function releaseHint(r: Pick<AppBuildReleaseV1, "platform" | "build">): string {
  return isVisionBuild(r) ? VISION_HINT : platformHint(r.platform);
}

/** iOS's one-time setup, as AppDrop asks for it: Tuft once, an Apple ID in Safari, then Developer Mode. */
export const IOS_SETUP_TITLE = "First time on iPhone? (1-time setup)";
export const IOS_SETUP_STEPS: readonly { text: string; strong?: string; after?: string; note?: string }[] = [
  { text: "Open the link in Safari on your iPhone and pair once with ", strong: "Tuft", after: "." },
  { text: "Sign in with your Apple ID in Safari.", note: "With a free Apple ID, apps renew every 7 days on their own; a paid Apple Developer account lasts about a year. Pill never sees your Apple ID." },
  { text: "Turn on ", strong: "Developer Mode", after: " when iOS asks. After that, every app and update is 1 tap." },
];

/** The Tailscale relay, for an iPhone that keeps Tailscale on (iOS runs one VPN at a time). */
export const RELAY_TITLE = "Install over Tailscale relay";
export const RELAY_COMMAND = "npx appdrop relay";
export const RELAY_RELINK_COMMAND = "npx appdrop relay --relink";
export const RELAY_REASON = "iOS runs one VPN at a time, so with Tailscale on, a relay on a computer in your tailnet stands in for AppDrop's.";
export const RELAY_STEPS: readonly string[] = [
  "Run the command on a computer in your tailnet.",
  "Scan the QR code it shows with your iPhone, then tap Allow in the browser you set up AppDrop in.",
  "Keep it running: installs and updates go through it.",
];
/** The relay's note for another iPhone, around its command. */
export const RELAY_RELINK_BEFORE = "For a different iPhone, run ";
export const RELAY_RELINK_AFTER = ".";
