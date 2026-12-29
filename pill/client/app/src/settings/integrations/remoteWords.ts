// A hosted MCP server's sign-in that could not start (`integration.remote_mcp_oauth_start`), or could not finish once
// the vendor sent the member back (`_poll`, `_finish`), as the member reads it. The hub words its refusal for its logs,
// with the vendor's addresses in it ("…/.well-known/oauth-protected-resource answered 503"), so `plainWords` alone would
// always fall back to a sentence that says nothing of why. The causes a member can act on are said plainly here; any
// other plain sentence of the hub's is said as it is; else a fallback.

import { plainWords } from "../../shell/refusals";
import { failureCopy } from "./failureCopy";
import { checkFailedAfterSignIn } from "./setupEnd";
import type { RawWay } from "./types";
import "../../i18n/catalogs/en/settingsInline";
import { t } from "../../i18n/t";

/** Who the sign-in is with, and whether its way has a client ID field to type an OAuth app of the member's own into. */
export interface StartFor {
  who: string;
  /** The way asks for a client ID (`remote_mcp_oauth.client_id`): only then is "enter its client ID here" said. */
  ownClient: boolean;
  /** What the sheet calls the company's subdomain it asks for ("company subdomain"), where the server's address has one. */
  subdomain?: string;
}

/** Where the member may bring an OAuth app of their own, the next step; else nothing to add. */
const ownApp = (f: StartFor) => (f.ownClient ? t("settingsInline.remoteWords.makeOauthAppSDeveloper", { who: f.who }) : "");

type Said<F> = ReadonlyArray<readonly [RegExp, (f: F, m: RegExpExecArray) => string]>;
type Who = Pick<StartFor, "who">;
/** Who a sign-in is with once the vendor sent the member back, and whether the app it signed in with is the member's. */
type FinishFor = Who & { membersApp: boolean };

/**
 * Whether a hosted server's way signs in with an OAuth app of the member's own: its client ID is a setup field, whole
 * (`{client_id}`: Zoom, Slack). Not where the manifest fixes one (ShipHero's), or the hub gets its own (Linear).
 */
export const membersApp = (way: RawWay | undefined): boolean => /^\{[^{}]+\}$/.test(way?.remote_mcp_oauth?.client_id ?? "");

/** What the first cause that `raw` names, and that has something to say of it here, says; else "". */
function causeOf<F>(causes: Said<F>, raw: string, f: F): string {
  for (const [re, said] of causes) {
    const m = re.exec(raw);
    const words = m ? said(f, m) : "";
    if (words) return words;
  }
  return "";
}

/** The vendor's server down, or at a private address, at any step, by what the hub's sentence carries. */
const SERVER_CAUSES: Said<Who> = [
  // The vendor's servers are down or overloaded (Run Cloud's "temporarily offline", 503 with Retry-After): for now. A
  // program's sign-in server says what it was asked too ("answered the code with 503", `oauth_pkce.rs` `read_granted`).
  [/answered (?:the .+ with )?5\d\d\b|temporarily offline|service unavailable/i, (f) => t("settingsInline.remoteWords.sServerNotAnsweringRight", { who: f.who })],
  // The vendor's server is named at an address inside a private network: Pill only calls a public one.
  [/resolves to a private/i, (f) => t("settingsInline.remoteWords.sServerAddressLeadsInto", { who: f.who })],
];

/** Pill's hub could not reach the vendor at all: no name found, no connection, no secure one, no answer in time. */
const UNREACHED = /does not resolve|did not resolve within|could not be reached|\bTLS to \S+ (?:failed|did not finish)|did not answer within|did not finish its answer|broke off its answer/i;

/** The vendor's side of a refused start, in the order they are checked. */
const START_CAUSES: Said<StartFor> = [
  // The server signs in at a host its manifest does not name (`remote_mcp.rs` `SignInHosts::hold`). The hub's whole
  // sentence, from its first word to its last: a vendor's own words (a refused registration's `error_description`) may
  // end as this one does, and must never have a host of their choosing named here.
  [
    /^the server names its [\w -]+ at `\S+`, on another host than its own: refused\. If the server does sign in there, add `([a-z0-9.-]+)` to permissions\.network in the plugin's manifest$/,
    (f, m) => t("settingsInline.remoteWords.sServerAskedSignWhich", { who: f.who, m: m[1]! }),
  ],
  // A company's own address (`{subdomain}.bamboohr.com`) that names another host for its sign-in: never followed.
  [/on another host than its own/i, (f) => t("settingsInline.remoteWords.pointedSignDifferentAddressSo", { who: f.who, v: f.subdomain ? t("settingsInline.remoteWords.checkThenTryAgain", { subdomain: f.subdomain }) : "" })],
  ...SERVER_CAUSES,
  [UNREACHED, (f) => t("settingsInline.remoteWords.hubCouldNotReachS", { who: f.who })],
  // The vendor refused to register Pill's app for its return address: both the hub's own and the pasted-back one, or
  // the pasted-back one alone. The hub says "refused the registration" of a 4xx alone (a 5xx is "answered 5xx", above),
  // whatever the endpoint's path. For good, not for now.
  [/refused the registration/i, (f) => t("settingsInline.remoteWords.refusedRegisterPillSign", { who: f.who, ownApp: ownApp(f) })],
  [
    /offers neither client id metadata documents nor dynamic client registration|offers no dynamic client registration/i,
    (f) => (f.ownClient ? t("settingsInline.remoteWords.needsOauthAppOwn", { who: f.who, ownApp: ownApp(f) }) : t("settingsInline.remoteWords.doesntLetPillRegisterSign", { who: f.who })),
  ],
  [/no protected resource metadata was found|names no authorization server|no authorization server metadata was found/i, (f) => t("settingsInline.remoteWords.sServerDidNotSay", { who: f.who })],
  // A name no company has: the vendor sends it on to its own site. The server's own address alone, asked first, says so
  // (a redirect further on is in "no protected resource metadata was found", above); any other server's is left as it was.
  [/answered with a redirect/i, (f) => (f.subdomain ? t("settingsInline.remoteWords.hasNoCompanyAddressCheck", { who: f.who, subdomain: f.subdomain }) : "")],
  [/does not offer PKCE|does not offer the authorization code flow/i, (f) => t("settingsInline.remoteWords.sSignDoesNotSupport", { who: f.who })],
  [/sign-ins are waiting already/i, () => t("settingsInline.remoteWords.tooManySignInsWaiting")],
];

/**
 * Why a hosted MCP server's sign-in could not start, in words: the cause the hub's refusal names (`who`'s server down,
 * not reached or private, refusing Pill's app, needing the member's own app where the way takes one, saying nothing of
 * its sign-in), else the hub's own sentence where it is plain, else `fallback`. Never the raw text: no address, code
 * or id.
 */
export function remoteStartWords(reason: unknown, f: StartFor, fallback: string): string {
  const raw = typeof reason === "string" ? reason : reason instanceof Error ? reason.message : "";
  return causeOf(START_CAUSES, raw, f) || plainWords(raw, fallback) || fallback;
}

/** The member said no on the vendor's page: the vendor sent them back with that, and no code. */
export const NOT_APPROVED = () => t("settingsInline.setupKinds.signWasNotApproved");
const TURNED_DOWN = /server refused the sign-in: (?:access_denied|user_denied|\w*cancel)|you did not approve the sign-in/i;

/** A sign-in that failed after the vendor's page, where nothing plainer is known. */
export const couldNotFinish = (who: string): string => t("settingsInline.remoteWords.sSignCouldNotFinish", { who });

/** What stopped a sign-in once the vendor sent the member back, in the order they are checked. */
const FINISH_CAUSES: Said<FinishFor> = [
  // A token meant for another server (`remote_mcp.rs` `verify_token_audience`). First: the hub quotes the `aud` the token
  // names, so one that reads "access_denied" or "answered 503" would else be taken for that cause.
  [/\bfor another audience than\b/i, (f) => couldNotFinish(f.who)],
  [TURNED_DOWN, () => NOT_APPROVED()],
  // The server's answer to its check (its list of tools) is past what the hub reads (`remote_mcp.rs`
  // `failure::TOO_LONG`; "or it was longer than" from an older hub). A token endpoint's is no sign-in yet.
  [/did not take the new sign-in: .*(?:answered with more than|or it was longer than)/i, (f) => t("settingsInline.remoteWords.signedButSentMoreThan", { who: f.who })],
  // Pill's own broker, never the vendor's server (`oauth_broker.rs` `granted`).
  [/the sign-in broker could not be reached/i, () => t("settingsInline.remoteWords.hubCouldNotReachPills")],
  ...SERVER_CAUSES,
  // The address was good enough to approve at, so it is not the member's to check now.
  [UNREACHED, (f) => t("settingsInline.remoteWords.hubCouldNotReachS2", { who: f.who })],
  // The new sign-in was had, and the vendor's server then refused it or did not list its tools.
  [/did not take the new sign-in/i, (f) => checkFailedAfterSignIn(f.who)],
  // Zoho's account is kept in another region than the way's Data center (`oauth_pkce.rs` `wrong_region`).
  [/data center \(([a-z0-9.-]+)\), not the one this profile names/i, (_, m) => t("settingsInline.remoteWords.accountAnotherDataCenterSet", { m: m[1]! })],
  // A hosted server's Read-only held by scopes: more was granted, or nothing said of it (`remote_mcp_oauth.rs`
  // `held_to_level`). What mends it turns on whose app it is. The member's own gives what it holds, or was ever granted
  // (Zoom's scopes, Slack's, Xero's): the same app may be refused every time, so another one is used. Pill's adds what it
  // was given there before, so that goes first; "If asked", since some vendors' page has the member choose (ShipHero,
  // Dovetail) and most do not. Never "pick another level": some offer Read-only alone, and a profile signed in again
  // keeps its own.
  [
    /the server granted more than reading, or did not say what it granted/i,
    (f) =>
      t("settingsInline.remoteWords.didNotConfirmReadOnly", { who: f.who }) +
      (f.membersApp ? t("settingsInline.remoteWords.useAppHasNeverHad") : t("settingsInline.remoteWords.removePillsAccessThenTry", { who: f.who })),
  ],
  // A program's, at any level: its server named no access (`oauth_pkce.rs` `Breach::Unclear`).
  [/the sign-in server did not say what it granted/i, (f) => t("settingsInline.remoteWords.didNotSayWhatAccess", { who: f.who })],
  // Any other word on the servers' talk, or on the address the vendor sent back: the hub's own stay under Details. Not
  // where it says what the member must do first (approve offline access, remove the app at the provider: `keep` in
  // `oauth_pkce.rs`), which trying again alone would not mend: that is said as it is.
  [/^(?!the sign-in server (?:gave no refresh token|granted more than))(?:the sign-in server|the authorization server|that address)\b/i, (f) => couldNotFinish(f.who)],
];

/**
 * An address, a part of its query (`code=…`), or an id: a sign-in's own (`rmo_…`, `opk_…`, `oac_…`), or any run as long as
 * one with an underscore and a digit in it. Never in a line said. A machine's name (`Build_01`) is none of them; a code's
 * (`invalid_grant`) is `plainWords`' to refuse.
 */
const RAW = /:\/\/|\w=\S|\b(?:rmo|opk|oac)_[\w-]|\b(?=[\w-]{20})(?=[\w-]*\d)[\w-]*_/i;

/**
 * Why a sign-in the hub runs (a hosted MCP server's, or a program's own) could not finish, in words: `NOT_APPROVED`
 * only where the member turned it down at the vendor; else what stopped it after (`who`'s server down or not reached,
 * its answer too long, its check not passed, more access than asked for, another data center), the hub's own sentence
 * where it is plain, or that it could not finish. Never the raw text, and never that the member did not approve what
 * they did. `own`: it signed in with an OAuth app of the member's own (`membersApp`).
 */
export function remoteFinishWords(reason: string, who: string, own = false): string {
  const cause = causeOf(FINISH_CAUSES, reason, { who, membersApp: own });
  if (cause) return cause;
  const said = failureCopy(reason, couldNotFinish(who), "hub").summary;
  return RAW.test(said) ? couldNotFinish(who) : said;
}

/**
 * The hub's word on a pasted address that is not this sign-in's return, the sign-in still waiting so it can be put right
 * in the field (`remote_mcp_oauth.rs` `pasted_return`, `oauth_pkce.rs` `checked_return`): fixed sentences with nothing
 * of the address in them, said as they are. Any other word on an address comes once the sign-in has ended.
 */
const PASTE_MISSED = /^that (?:address (?:carries no sign-in code|is from another sign-in:|is too long)|is not the address this sign-in)/i;

/**
 * Why a pasted address did not finish the sign-in, for the line under its field: what is wrong with the address, where
 * that is it; else as `remoteFinishWords` says it. A refusal that ended the sign-in is the sheet's own failure, not this
 * field's (`waitRemoteMcpOauth`'s `finish` waits for the poll that says so): only one the poll did not end comes here.
 */
export const pasteMissWords = (reason: string, who: string, own = false): string => (PASTE_MISSED.test(reason) ? plainWords(reason, couldNotFinish(who)) : remoteFinishWords(reason, who, own));
