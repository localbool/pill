// A hosted MCP server's sign-in that could not start (`integration.remote_mcp_oauth_start`), or could not finish once
// the vendor sent the member back (`_poll`, `_finish`), as the member reads it. The hub words its refusal for its logs,
// with the vendor's addresses in it ("…/.well-known/oauth-protected-resource answered 503"), so `plainWords` alone would
// always fall back to a sentence that says nothing of why. The causes a member can act on are said plainly here; any
// other plain sentence of the hub's is said as it is; else a fallback.

import { plainWords } from "../../shell/refusals";
import { failureCopy } from "./failureCopy";
import { checkFailedAfterSignIn } from "./setupEnd";

/** Who the sign-in is with, and whether its way has a client ID field to type an OAuth app of the member's own into. */
export interface StartFor {
  who: string;
  /** The way asks for a client ID (`remote_mcp_oauth.client_id`): only then is "enter its client ID here" said. */
  ownClient: boolean;
  /** What the sheet calls the company's subdomain it asks for ("company subdomain"), where the server's address has one. */
  subdomain?: string;
}

/** Where the member may bring an OAuth app of their own, the next step; else nothing to add. */
const ownApp = (f: StartFor) => (f.ownClient ? ` Make an OAuth app in ${f.who}'s developer settings and enter its client ID here.` : "");

type Said<F> = ReadonlyArray<readonly [RegExp, (f: F, m: RegExpExecArray) => string]>;
type Who = Pick<StartFor, "who">;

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
  [/answered (?:the .+ with )?5\d\d\b|temporarily offline|service unavailable/i, (f) => `${f.who}'s server is not answering right now. Try again later.`],
  // The vendor's server is named at an address inside a private network: Pill only calls a public one.
  [/resolves to a private/i, (f) => `${f.who}'s server address leads into a private network. Pill only signs in to public servers.`],
];

/** Pill's hub could not reach the vendor at all: no name found, no connection, no secure one, no answer in time. */
const UNREACHED = /does not resolve|did not resolve within|could not be reached|\bTLS to \S+ (?:failed|did not finish)|did not answer within|did not finish its answer|broke off its answer/i;

/** The vendor's side of a refused start, in the order they are checked. */
const START_CAUSES: Said<StartFor> = [
  // A company's own address (`{subdomain}.bamboohr.com`) that names another host for its sign-in: never followed.
  [/on another host than its own/i, (f) => `${f.who} pointed the sign-in at a different address, so Pill stopped.${f.subdomain ? ` Check the ${f.subdomain}, then try again.` : ""}`],
  ...SERVER_CAUSES,
  [UNREACHED, (f) => `Your hub could not reach ${f.who}'s server. Check the hub's internet connection and the server address, then try again.`],
  // The vendor refused to register Pill's app for its return address: both the hub's own and the pasted-back one, or
  // the pasted-back one alone. The hub says "refused the registration" of a 4xx alone (a 5xx is "answered 5xx", above),
  // whatever the endpoint's path. For good, not for now.
  [/refused the registration/i, (f) => `${f.who} refused to register Pill for sign-in.${ownApp(f)}`],
  [
    /offers neither client id metadata documents nor dynamic client registration|offers no dynamic client registration/i,
    (f) => (f.ownClient ? `${f.who} needs an OAuth app of your own.${ownApp(f)}` : `${f.who} doesn't let Pill register for sign-in.`),
  ],
  [/no protected resource metadata was found|names no authorization server|no authorization server metadata was found/i, (f) => `${f.who}'s server did not say how to sign in. Check the server address, then try again.`],
  // A name no company has: the vendor sends it on to its own site. The server's own address alone, asked first, says so
  // (a redirect further on is in "no protected resource metadata was found", above); any other server's is left as it was.
  [/answered with a redirect/i, (f) => (f.subdomain ? `${f.who} has no company at that address. Check the ${f.subdomain}.` : "")],
  [/does not offer PKCE|does not offer the authorization code flow/i, (f) => `${f.who}'s sign-in does not support the secure flow Pill uses.`],
  [/sign-ins are waiting already/i, () => "Too many sign-ins are waiting. Finish or stop one, then try again."],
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
export const NOT_APPROVED = "The sign-in was not approved.";
const TURNED_DOWN = /server refused the sign-in: (?:access_denied|user_denied|\w*cancel)|you did not approve the sign-in/i;

/** A sign-in that failed after the vendor's page, where nothing plainer is known. */
export const couldNotFinish = (who: string): string => `${who}'s sign-in could not finish. Try again.`;

/** What stopped a sign-in once the vendor sent the member back, in the order they are checked. */
const FINISH_CAUSES: Said<Who> = [
  [TURNED_DOWN, () => NOT_APPROVED],
  // The server's answer to its check (its list of tools) is past what the hub reads (`remote_mcp.rs`
  // `failure::TOO_LONG`; "or it was longer than" from an older hub). A token endpoint's is no sign-in yet.
  [/did not take the new sign-in: .*(?:answered with more than|or it was longer than)/i, (f) => `Signed in, but ${f.who} sent more than Pill can read.`],
  // Pill's own broker, never the vendor's server (`oauth_broker.rs` `granted`).
  [/the sign-in broker could not be reached/i, () => "Your hub could not reach Pill's sign-in service. Try again later."],
  ...SERVER_CAUSES,
  // The address was good enough to approve at, so it is not the member's to check now.
  [UNREACHED, (f) => `Your hub could not reach ${f.who}'s server. Check the hub's internet connection, then try again.`],
  // The new sign-in was had, and the vendor's server then refused it or did not list its tools.
  [/did not take the new sign-in/i, (f) => checkFailedAfterSignIn(f.who)],
  // Zoho's account is kept in another region than the way's Data center (`oauth_pkce.rs` `wrong_region`).
  [/data center \(([a-z0-9.-]+)\), not the one this profile names/i, (_, m) => `Your account is in another data center. Set Data center to ${m[1]}, then try again.`],
  // Any other word on the servers' talk, or on the address the vendor sent back: the hub's own stay under Details. Not
  // where it says what the member must do first (approve offline access, remove the app at the provider: `keep` in
  // `oauth_pkce.rs`), which trying again alone would not mend: that is said as it is.
  [/^(?!the sign-in server (?:gave no refresh token|granted more than))(?:the sign-in server|the authorization server|that address)\b/i, (f) => couldNotFinish(f.who)],
];

/**
 * Why a sign-in the hub runs (a hosted MCP server's, or a program's own) could not finish, in words: `NOT_APPROVED`
 * only where the member turned it down at the vendor; else what stopped it after (`who`'s server down or not reached,
 * its answer too long, its check not passed, another data center), the hub's own sentence where it is plain, or that it
 * could not finish. Never the raw text, and never that the member did not approve what they did.
 */
export const remoteFinishWords = (reason: string, who: string): string => causeOf(FINISH_CAUSES, reason, { who }) || failureCopy(reason, couldNotFinish(who), "hub").summary;
