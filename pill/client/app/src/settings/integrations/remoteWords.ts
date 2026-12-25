// A hosted MCP server's sign-in that could not start (`integration.remote_mcp_oauth_start`), as the member reads it.
// The hub words its refusal for its logs, with the vendor's addresses in it ("…/.well-known/oauth-protected-resource
// answered 503"), so `plainWords` alone would always fall back to a sentence that says nothing of why. The causes a
// member can act on are said plainly here; any other plain sentence of the hub's is said as it is; else `fallback`.

import { plainWords } from "../../shell/refusals";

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

/** The vendor's side of a refusal, by what the hub's sentence carries, in the order they are checked. */
const CAUSES: ReadonlyArray<readonly [RegExp, (f: StartFor) => string]> = [
  // A company's own address (`{subdomain}.bamboohr.com`) that names another host for its sign-in: never followed.
  [/on another host than its own/i, (f) => `${f.who} pointed the sign-in at a different address, so Pill stopped.${f.subdomain ? ` Check the ${f.subdomain}, then try again.` : ""}`],
  // The vendor's servers are down or overloaded (Run Cloud's "temporarily offline", 503 with Retry-After): for now.
  [/answered 5\d\d\b|temporarily offline|service unavailable/i, (f) => `${f.who}'s server is not answering right now. Try again later.`],
  // The vendor's server is named at an address inside a private network: Pill only calls a public one.
  [/resolves to a private/i, (f) => `${f.who}'s server address leads into a private network. Pill only signs in to public servers.`],
  // Pill's hub could not reach the vendor at all: no name found, no connection, no answer in time.
  [
    /does not resolve|did not resolve within|could not be reached|did not answer within|did not finish its answer|broke off its answer/i,
    (f) => `Your hub could not reach ${f.who}'s server. Check the hub's internet connection and the server address, then try again.`,
  ],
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
  for (const [re, said] of CAUSES) {
    const words = re.test(raw) ? said(f) : "";
    if (words) return words;
  }
  return plainWords(raw, fallback) || fallback;
}
