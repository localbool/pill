// A release deliverable (NI-P2, `application/vnd.pill.release+json`): the snapshot the hub keeps of one published build
// (AppDrop's `app_build` now, a web deploy's `web_deploy` with NI-W1), one revision per build. Read here, fail-closed:
// a payload this file does not fully trust draws no card at all, and a part of it that is not trusted (an icon that is
// not a PNG, a label that is too long) is dropped alone. The only link ever drawn is the one rebuilt from the drop's id
// (`https://appdrop.app/d/<id>`): never a manage or claim link, a fragment, a query, or another host's. Pure: no page,
// no Solid, so the tests read it as it is.

import { around } from "../around";
import "../../i18n/catalogs/en/deliverables";
import { localeNow } from "../../i18n/current";
import { t } from "../../i18n/t";
import { timeWords } from "../../i18n/timeWords";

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

/** The hosts a web deploy comes from (NI-W1): the catalog's ids. */
export type WebDeployProvider = "vercel" | "cloudflare" | "netlify" | "railway" | "flyctl";
export type WebDeployEnvironment = "production" | "preview" | "staging";
export type WebDeployStatus = "ready" | "building" | "queued" | "failed" | "canceled" | "rolled_back";
export type WebDeployTargetKind = "worker" | "pages" | "site" | "service" | "app";

/**
 * One deploy of a web app (NI-W1: Vercel, Cloudflare, Netlify, Railway, Fly.io), as the hub snapshots it after a deploy,
 * a promotion or a rollback ran: the same shell's other kind (`kind: "web_deploy"`), one revision per deploy.
 */
export interface WebDeployReleaseV1 {
  schema: 1;
  kind: "web_deploy";
  provider: WebDeployProvider;
  /** Always the provider's own name (`Fly.io`), whatever the snapshot said. */
  provider_name: string;
  deploy_id: string;
  /** The deploy's own `https://` address, checked (`safeDeployUrl`). */
  url: string;
  /** The domain it serves, when it has one (`pill.dev`). */
  target_domain: string | null;
  name: string;
  environment: WebDeployEnvironment;
  status: WebDeployStatus;
  branch: string | null;
  commit: string | null;
  /** The deliverable's revision: 1 for its first deploy. */
  revision: number;
  build_duration_ms: number | null;
  /** The profile the deploy ran as; shown only when it is not the default. */
  profile: string | null;
  previous_healthy_deploy_id: string | null;
  previous_healthy_url: string | null;
  previous_healthy_commit: string | null;
  can_promote: boolean;
  can_rollback: boolean;
  promoted_from_deploy_id: string | null;
  rolled_back_to_deploy_id: string | null;
  warnings: string[];
  published_at: number | null;
  target_kind: WebDeployTargetKind | null;
  site_id: string | null;
  project_id: string | null;
  service_name: string | null;
  image_ref: string | null;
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
 * The release a snapshot holds, or null when it is not one this file trusts whole: its JSON (text, bytes or parsed),
 * schema 1, and either an AppDrop `app_build` (a drop id, a share link that is exactly the drop's, a name, a platform
 * and a revision) or a `web_deploy` (`parseWebDeploy`). A part that does not hold (an icon, a label, a warning, a
 * previous deploy's address) is dropped alone.
 */
export function parseReleasePayload(raw: unknown): ReleaseDeliverableV1 | null {
  const v = decodedJson(raw);
  if (!isObj(v) || v.schema !== 1) return null;
  if (v.kind === "app_build") return parseAppBuild(v);
  if (v.kind === "web_deploy") return parseWebDeploy(v);
  return null;
}

/** A snapshot's JSON: text, bytes (strict UTF-8) or already parsed; null when it can't be read. */
function decodedJson(raw: unknown): unknown {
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
  return v;
}

/** An AppDrop `app_build`, whole, or null. */
function parseAppBuild(v: Record<string, unknown>): AppBuildReleaseV1 | null {
  if (v.schema !== 1 || v.kind !== "app_build" || v.provider !== "appdrop") return null;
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

// ------------------------------------------------------------------------------------------------- web deploys

/** The web deploy providers, by catalog id, with the name each card says. */
export const WEB_DEPLOY_PROVIDERS: Readonly<Record<WebDeployProvider, string>> = {
  vercel: "Vercel",
  cloudflare: "Cloudflare",
  netlify: "Netlify",
  railway: "Railway",
  flyctl: "Fly.io",
};
const ENVIRONMENTS: readonly WebDeployEnvironment[] = ["production", "preview", "staging"];
const STATUSES: readonly WebDeployStatus[] = ["ready", "building", "queued", "failed", "canceled", "rolled_back"];
const TARGET_KINDS: readonly WebDeployTargetKind[] = ["worker", "pages", "site", "service", "app"];
/** The longest deploy address read. */
export const DEPLOY_URL_MOST = 2048;
/** What a card's head says a web deploy is, in place of `App build`. */
export const WEB_DEPLOY_CARD_WORD = "Web deploy";

/** Whether a catalog id is one of the web deploy providers. */
export function isWebDeployProvider(id: unknown): id is WebDeployProvider {
  return typeof id === "string" && Object.hasOwn(WEB_DEPLOY_PROVIDERS, id);
}

/** Whether a deliverable's source is a web deploy's: a provider document of one of the five hosts. */
export function isWebDeploySource(source: { kind?: string; provider?: string } | null | undefined): boolean {
  return !!source && source.kind === "provider" && isWebDeployProvider(source.provider);
}

/** A deploy's own id, a site's, a project's or a service's: letters, digits and `._:-`, at most 128. */
const DEPLOY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** A git branch as people name them: no leading `-`, no `..`, no spaces, at most 200. */
const BRANCH_RE = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/+-]{1,200}$/;
/** A commit's hash, 7 to 64 hex digits. */
const COMMIT_RE = /^[0-9a-fA-F]{7,64}$/;
/** A domain: dotted labels and a letter TLD, at most 253. */
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** A profile's slug. */
const PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** An image reference (`registry.fly.io/app:deployment-01H…`, `@sha256:…`). */
const IMAGE_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,299}$/;

const matched = (v: unknown, re: RegExp): string | null => (typeof v === "string" && re.test(v) ? v : null);

/**
 * A deploy's address, kept only when it is a public `https://` name, as the hub keeps one: a URL that parses, `https`,
 * no user or password, no whitespace, control character, invisible format mark or backslash, at most 2048 characters,
 * and a host that is a DNS name: never an IP literal (IPv4 in any form `URL` reads, or IPv6), `localhost`, a single
 * label, or an internal name (`.local`, `.internal`, `.localhost`, `.home.arpa`). Null for anything else.
 */
export function safeDeployUrl(v: unknown): string | null {
  // Counted in bytes, as the hub counts it and a QR code holds it.
  if (typeof v !== "string" || !v || v.length > DEPLOY_URL_MOST || new TextEncoder().encode(v).length > DEPLOY_URL_MOST) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f-\u009f\u2028\u2029\\]/.test(v)) return null;
  if (/\p{Cf}/u.test(v)) return null;
  if (!v.startsWith("https://")) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!host) return null;
  // An IP literal is never a deploy's address (`URL` writes `0x7f.1` and `2130706433` as `127.0.0.1`).
  if (host.startsWith("[") || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;
  if (!host.includes(".") || host === "localhost" || /\.(?:localhost|local|internal|home\.arpa|lan|intranet)$/.test(host)) return null;
  return v;
}

/**
 * A web deploy, whole, or null: one of the five providers, a deploy id, a public `https://` address, a name, an
 * environment, a status and a revision. The provider's name is the card's own, never the snapshot's. Promote holds only
 * for a ready deploy that is not production, Roll back only with a previous healthy deploy to go back to.
 */
function parseWebDeploy(v: Record<string, unknown>): WebDeployReleaseV1 | null {
  if (v.schema !== 1 || v.kind !== "web_deploy" || !isWebDeployProvider(v.provider)) return null;
  const provider = v.provider;
  const deployId = matched(v.deploy_id, DEPLOY_ID_RE);
  const url = safeDeployUrl(v.url);
  const name = clean(v.name, NAME_MOST);
  const environment = ENVIRONMENTS.find((e) => e === v.environment);
  const status = STATUSES.find((s) => s === v.status);
  const revision = safeUint(v.revision);
  if (!deployId || !url || !name || !environment || !status || !revision) return null;
  const domain = typeof v.target_domain === "string" ? v.target_domain.trim().toLowerCase() : null;
  const commit = matched(v.commit, COMMIT_RE)?.toLowerCase() ?? null;
  const prevId = matched(v.previous_healthy_deploy_id, DEPLOY_ID_RE);
  const prevCommit = matched(v.previous_healthy_commit, COMMIT_RE)?.toLowerCase() ?? null;
  const profile = matched(v.profile, PROFILE_RE);
  const warnings = Array.isArray(v.warnings) ? v.warnings.map((w) => clean(w, WARNING_MOST)).filter((w): w is string => !!w).slice(0, WARNINGS_MOST) : [];
  return {
    schema: 1,
    kind: "web_deploy",
    provider,
    provider_name: WEB_DEPLOY_PROVIDERS[provider],
    deploy_id: deployId,
    url,
    target_domain: domain && DOMAIN_RE.test(domain) ? domain : null,
    name,
    environment,
    status,
    branch: matched(v.branch, BRANCH_RE),
    commit,
    revision,
    build_duration_ms: safeUint(v.build_duration_ms),
    profile,
    previous_healthy_deploy_id: prevId,
    previous_healthy_url: prevId ? safeDeployUrl(v.previous_healthy_url) : null,
    previous_healthy_commit: prevId ? prevCommit : null,
    can_promote: v.can_promote === true && status === "ready" && environment !== "production",
    can_rollback: v.can_rollback === true && !!prevId && prevId !== deployId,
    promoted_from_deploy_id: matched(v.promoted_from_deploy_id, DEPLOY_ID_RE),
    rolled_back_to_deploy_id: matched(v.rolled_back_to_deploy_id, DEPLOY_ID_RE),
    warnings,
    published_at: safeUint(v.published_at),
    target_kind: TARGET_KINDS.find((k) => k === v.target_kind) ?? null,
    site_id: matched(v.site_id, DEPLOY_ID_RE),
    project_id: matched(v.project_id, DEPLOY_ID_RE),
    service_name: clean(v.service_name, 120),
    image_ref: matched(v.image_ref, IMAGE_RE),
  };
}

/** `Prod`, `Preview`, `Staging`. */
export function webDeployEnvLabel(e: WebDeployEnvironment): string {
  return e === "production" ? t("deliverables.deploy.prod") : e === "staging" ? t("deliverables.deploy.staging") : t("deliverables.deploy.preview");
}

/** `Ready`, `Building`, `Queued`, `Failed`, `Canceled`, `Rolled back`. */
export function webDeployStatusLabel(s: WebDeployStatus): string {
  return s === "rolled_back" ? t("deliverables.deploy.rolledBack") : t(`deliverables.deploy.status.${s}`);
}

/** `Deploy #N`: the deliverable's revision. */
export function deployBadgeLabel(revision: number): string {
  return t("deliverables.deploy.number", { n: String(revision) });
}

/** A commit as people read one: its first 7 hex digits. */
export function shortCommit(c: string | null | undefined): string {
  return c ? c.slice(0, 7) : "";
}

/** A build's length in tabular figures: `0s`, `42s`, `1m 05s`, `1h 02m`; "" when unknown. */
export function formatDeployDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  const say = timeWords(localeNow());
  if (say) return s < 60 ? say("seconds", { n: s }) : m < 60 ? say("minutes", { n: m }) + say("seconds", { n: s % 60 }) : say("hours", { n: Math.floor(m / 60) }) + say("minutes", { n: m % 60 });
  if (s < 60) return `${s}s`;
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** An address as its bar says it: no scheme, no trailing `/`. */
export function urlLabel(url: string): string {
  return url.replace(/^https:\/\//, "").replace(/\/$/, "");
}

/** What Roll back goes back to: the previous healthy deploy's short commit, else its id (cut to 16). */
export function rollbackTargetLabel(r: Pick<WebDeployReleaseV1, "previous_healthy_commit" | "previous_healthy_deploy_id">): string {
  if (r.previous_healthy_commit) return shortCommit(r.previous_healthy_commit);
  const id = r.previous_healthy_deploy_id ?? "";
  return id.length > 16 ? `${id.slice(0, 15)}…` : id;
}

/** Whether a deploy offers Promote to Prod: ready, not production, its snapshot says it can. */
export function offersPromote(r: Pick<WebDeployReleaseV1, "can_promote" | "status" | "environment">): boolean {
  return r.can_promote && r.status === "ready" && r.environment !== "production";
}

/** Whether a deploy offers Roll back: its snapshot says it can, with a previous healthy deploy to go back to. */
export function offersRollback(r: Pick<WebDeployReleaseV1, "can_rollback" | "previous_healthy_deploy_id">): boolean {
  return r.can_rollback && !!r.previous_healthy_deploy_id;
}

/** `1 warning`, `3 warnings`. */
const warningsWord = (n: number): string => t(n === 1 ? "deliverables.build.warningOne" : "deliverables.build.warningMany", { n: String(n) });

/** One line of a web deploy's Compare ledger. */
export interface WebDeployDelta {
  key: "environment" | "status" | "domain" | "url" | "branch" | "commit" | "revision" | "warnings";
  label: string;
  before: string;
  after: string;
  changed: boolean;
}

/** The fields Compare sets side by side, earlier deploy first: Environment, Status, Domain, URL, Branch, Commit, Revision, Warnings. */
export function webDeployDeltas(before: WebDeployReleaseV1, after: WebDeployReleaseV1): WebDeployDelta[] {
  const none = t("deliverables.pr.none");
  const warn = (r: WebDeployReleaseV1) => (r.warnings.length ? warningsWord(r.warnings.length) : none);
  const rows: WebDeployDelta[] = [
    { key: "environment", label: t("deliverables.deploy.environment"), before: webDeployEnvLabel(before.environment), after: webDeployEnvLabel(after.environment), changed: false },
    { key: "status", label: t("deliverables.deploy.status"), before: webDeployStatusLabel(before.status), after: webDeployStatusLabel(after.status), changed: false },
    { key: "domain", label: t("deliverables.deploy.domain"), before: before.target_domain ?? none, after: after.target_domain ?? none, changed: false },
    { key: "url", label: t("deliverables.deploy.url"), before: urlLabel(before.url), after: urlLabel(after.url), changed: false },
    { key: "branch", label: t("deliverables.deploy.branch"), before: before.branch ?? none, after: after.branch ?? none, changed: false },
    { key: "commit", label: t("deliverables.deploy.commit"), before: shortCommit(before.commit) || none, after: shortCommit(after.commit) || none, changed: false },
    { key: "revision", label: t("deliverables.deploy.revision"), before: deployBadgeLabel(before.revision), after: deployBadgeLabel(after.revision), changed: false },
    { key: "warnings", label: t("deliverables.build.warnings"), before: warn(before), after: warn(after), changed: false },
  ];
  for (const r of rows) r.changed = r.before !== r.after;
  return rows;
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
  return t("deliverables.build.version", { version: r.version });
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
  return revision > 1 ? t("deliverables.build.update", { n: String(revision) }) : t("deliverables.build.first");
}

/** A build file's kind as its extension (`.ipa`, `.apk`); "" when unknown. */
export function artifactLabel(type: string): string {
  return type ? `.${type}` : "";
}

/** How a size changed between two builds: `+1.2 MB`, `−340 KB`, `No change`; "" when either size is not known. */
export function sizeDelta(before: number | null, after: number | null): string {
  if (before === null || after === null) return "";
  const d = after - before;
  if (d === 0) return t("deliverables.build.noChange");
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
  const size = (r: AppBuildReleaseV1) => formatBuildSize(r.size_bytes) || t("deliverables.build.unknown");
  const warn = (r: AppBuildReleaseV1) => (r.warnings.length ? warningsWord(r.warnings.length) : t("deliverables.pr.none"));
  const rows: ReleaseDelta[] = [
    { key: "version", label: t("deliverables.build.versionAgain"), before: versionSummary(before), after: versionSummary(after), changed: false },
    { key: "size", label: t("deliverables.build.size"), before: size(before), after: size(after), delta: sizeDelta(before.size_bytes, after.size_bytes), changed: false },
    { key: "revision", label: t("deliverables.deploy.revision"), before: updateBadgeLabel(before.revision), after: updateBadgeLabel(after.revision), changed: false },
    { key: "label", label: t("deliverables.build.label"), before: before.label ?? t("deliverables.pr.none"), after: after.label ?? t("deliverables.pr.none"), changed: false },
    { key: "warnings", label: t("deliverables.build.warnings"), before: warn(before), after: warn(after), changed: false },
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
  return p === "android" ? t("deliverables.build.tapToDownloadInstall") : p === "macos" ? t("deliverables.build.downloadOpenOnMac") : "";
}

/** The hint an Apple Vision Pro build stands under in place of iPhone's setup and relay. */
const visionHint = (): string => t("deliverables.build.vision");

/** A build's one-line hint: Apple Vision Pro's for a visionOS build, else its platform's (`platformHint`). */
export function releaseHint(r: Pick<AppBuildReleaseV1, "platform" | "build">): string {
  return isVisionBuild(r) ? visionHint() : platformHint(r.platform);
}

/** One step of iOS's setup: a part of it said in bold where it has one, and a note under it. */
export interface SetupStep {
  text: string;
  strong?: string;
  after?: string;
  note?: string;
}

const stepWith = (whole: string, strong: string): SetupStep => {
  const { before, after } = around(whole, strong);
  return { text: before, strong, after };
};

/** iOS's one-time setup, as AppDrop asks for it: Tuft once, an Apple ID in Safari, then Developer Mode. */
export function iosSetupSteps(): readonly SetupStep[] {
  const mode = t("deliverables.build.iosDevMode");
  return [
    stepWith(t("deliverables.build.iosPair", { app: "Tuft" }), "Tuft"),
    { text: t("deliverables.build.iosSignIn"), note: t("deliverables.build.iosSignInNote") },
    stepWith(t("deliverables.build.iosDev", { mode }), mode),
  ];
}

/** The Tailscale relay, for an iPhone that keeps Tailscale on (iOS runs one VPN at a time). */
export const RELAY_COMMAND = "npx appdrop relay";
export const RELAY_RELINK_COMMAND = "npx appdrop relay --relink";
export const relaySteps = (): readonly string[] => [t("deliverables.build.relayRun"), t("deliverables.build.relayScan"), t("deliverables.build.relayKeep")];
/** The relay's note for another iPhone, around its command. */
export const relayRelink = (): { before: string; after: string } => around(t("deliverables.build.relayOther", { command: RELAY_RELINK_COMMAND }), RELAY_RELINK_COMMAND);
