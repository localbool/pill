// What a vault row leads with (VS-3R): a password manager's own mark, or an entry's, on the kit's soft tile
// (`.um-int-ic`, the one Settings > Integrations draws), in one tone: the text's. Nothing is fetched to draw one.
//
// - ManagerMark: the seven managers' marks, their geometry from Simple Icons (CC0; THIRD_PARTY_NOTICES.md), each
//   scaled to the same optical size.
// - EntryMark: a login by the mark of the site it signs in to, where the app already ships that service's icon (the
//   integrations' own) and the login's host is exactly that service's (or under it): never by a word in the host, so
//   `github.example` is never shown as GitHub. A key, a plain secret and a one-time code by the service its owner names it
//   for (`Stripe live`, `SENTRY_TOKEN`): its first word alone, and only a word that is a service's own name. Every other
//   entry by the glyph of its kind.

import { Show, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import { entryHosts } from "@pill/sync";
import type { VaultEntry, VaultProvider } from "@pill/sync";
import { Ic } from "../ui";
import { KIND_ICON } from "../asks/SecretKindChip";
import { INTEGRATION_ICONS } from "./integrations/icons.gen";
import type { IconDef } from "./integrations/icons.gen";
import { IconGlyph } from "./integrations/parts";

const FILL = { fill: "currentColor" } as const;
const mark = (viewBox: string, d: string): IconDef & { viewBox: string } => ({ attrs: FILL, viewBox, nodes: [["path", { d }]] });

/** Each manager's mark, on a grid of its own so all seven read at one size on the tile. */
export const MANAGER_MARKS: Readonly<Record<VaultProvider, IconDef & { viewBox: string }>> = {
  apple_passwords: mark("0 0 24 24", "M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"),
  onepassword: mark("0 0 24 24", "M12 0c6.627 0 12 5.373 12 12 0 6.628-5.373 12-12 12S0 18.628 0 12C0 5.373 5.373 0 12 0m-.893 4.86c-.485 0-.727.001-.913.095a.87.87 0 0 0-.378.379c-.094.185-.095.428-.095.912v2.747c0 .12 0 .182.016.238q.02.075.065.138a1 1 0 0 0 .175.162l.695.564c.113.092.17.139.19.194a.22.22 0 0 1 0 .15c-.02.056-.077.102-.19.194l-.695.564a1 1 0 0 0-.175.162.4.4 0 0 0-.065.138 1 1 0 0 0-.016.238v6.019c0 .485 0 .728.095.913a.87.87 0 0 0 .378.378c.186.094.428.094.913.094h1.786c.485 0 .727 0 .913-.094a.87.87 0 0 0 .378-.378c.095-.185.095-.428.095-.913v-2.747c0-.12 0-.182-.016-.238a.4.4 0 0 0-.065-.138 1 1 0 0 0-.175-.162l-.695-.564c-.113-.092-.17-.138-.191-.193a.22.22 0 0 1 0-.152c.02-.055.078-.1.19-.193l.696-.564a1 1 0 0 0 .175-.162.4.4 0 0 0 .065-.138 1 1 0 0 0 .016-.238V6.246c0-.484 0-.727-.095-.912a.87.87 0 0 0-.378-.379c-.186-.094-.428-.094-.913-.094Z"),
  bitwarden: mark("0 0 24 24", "M21.722.296A.964.964 0 0 0 21.018 0H2.982a.959.959 0 0 0-.703.296.96.96 0 0 0-.297.702v12c0 .895.174 1.783.523 2.665.349.88.783 1.66 1.3 2.345.517.68 1.132 1.346 1.848 1.993a21.807 21.807 0 0 0 1.98 1.609c.605.427 1.235.83 1.893 1.212.657.381 1.125.638 1.4.772.276.134.5.241.664.311a.916.916 0 0 0 .814 0c.168-.073.389-.177.667-.311.275-.134.743-.394 1.401-.772a25.305 25.305 0 0 0 1.894-1.212A21.891 21.891 0 0 0 18.348 20c.716-.647 1.33-1.31 1.847-1.993s.949-1.463 1.3-2.345c.35-.879.524-1.767.524-2.665V1.001a.95.95 0 0 0-.297-.705zm-2.325 12.815c0 4.344-7.397 8.087-7.397 8.087V2.57h7.397v10.54z"),
  proton_pass: mark("-1.2 -1.2 26.4 26.4", "M2.474 17.75V24h4.401v-5.979c0-.582.232-1.14.645-1.551a2.204 2.204 0 0 1 1.556-.643h4.513a7.955 7.955 0 0 0 5.612-2.318 7.907 7.907 0 0 0 2.325-5.595 7.91 7.91 0 0 0-2.325-5.596A7.958 7.958 0 0 0 13.587 0H2.474v7.812h4.401V4.129h6.416c.995 0 1.951.394 2.656 1.097.704.7 1.1 1.653 1.101 2.646a3.742 3.742 0 0 1-1.101 2.648 3.766 3.766 0 0 1-2.656 1.097H8.627a6.158 6.158 0 0 0-4.352 1.795 6.133 6.133 0 0 0-1.801 4.338Z"),
  keeper: mark("0 0 24 24", "M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm1.365 1.788 1.854.472v2.597l2.073-1.704 1.537 1.135-3.949 3.247-1.515-.008zm-9.067 15.54L2.445 15.75V8.7L4.298 7zm3.631 2.22L6.076 21.16V3l1.853 1.614zm9.363 1.555-2.073-1.705v2.597l-1.854.473v-5.74l1.515-.007 3.95 3.246zm2.733-2.473-4.604-3.674h-3.826v7.512H9.742v-9.365h6.329l5.11 4.078zm2.62-8.329-2.059 1.7 2.059 1.698-1.181 1.431L17.67 12l3.793-3.13zm-6.574.6H9.742V1.534h1.853v7.512h3.826l4.604-3.674 1.156 1.449z"),
  dashlane: mark("-0.6 -0.6 25.2 25.2", "M20.89 7.7189c0-.1488-.1488-.2976-.3575-.3571l-2.502-.9221c-.4166-.1786-.8932.0297-.8932.3277V17.25c0 .1487.1488.3273.2977.3868l2.5614.9222c.3872.1487.8936-.0596.8936-.3873zm-4.676-3.663c0-.1492-.1489-.298-.3576-.3575l-2.5015-.9221c-.417-.1786-.8936.0297-.8936.3278v6.3723c0 .1488.1487.3273.2976.3873l2.5614.9221c.3873.1492.8937-.0595.8937-.3869zm0 11.4663c0-.1488-.1489-.2975-.3576-.3571l-2.5015-.9221c-.417-.1786-.8936.0297-.8936.3277v6.3724c0 .1488.1487.3273.2976.3869l2.5614.922c.3873.1493.8937-.0594.8937-.3872zm-4.6761 1.281c0-.1489-.1488-.298-.3575-.3576l-2.5015-.9221c-.4192-.1786-.8937.0297-.8937.3277v6.7903c0 .1487.1488.3277.2977.3872l2.5614.9222c.3872.1493.8936-.0595.8936-.387zm0-15.4579c0-.1488-.1488-.2976-.3575-.3571L8.6789.066c-.4192-.1786-.8937.0297-.8937.3277v6.7903c0 .1492.1488.3277.2977.3873l2.5614.922c.3872.1488.8936-.0594.8936-.3872zm-4.6752.2683c0-.1488-.1488-.298-.3575-.3576L4.0037.334C3.5867.1553 3.11.3636 3.11.6617v21.7409c0 .1487.1488.3273.298.3868l2.561.9222c.3874.1488.8937-.0595.8937-.3874z"),
  keepassxc: mark("0 0 24 24", "M12 0C5.378 0 0 5.378 0 12c0 6.623 5.378 12 12 12 6.623 0 12-5.377 12-12 0-6.622-5.377-12-12-12zm0 .791a11.203 11.203 0 0 1 11.209 11.21A11.202 11.202 0 0 1 12 23.208 11.203 11.203 0 0 1 .791 12 11.203 11.203 0 0 1 12.001.791zm0 1.871a9.356 9.356 0 0 0-1.705.162A1.746 1.746 0 0 0 12 4.95a1.746 1.746 0 0 0 1.706-2.126A9.342 9.342 0 0 0 12 2.662zM7.2 4a9.338 9.338 0 0 0-4.54 8 9.338 9.338 0 0 0 18.677 0 9.338 9.338 0 0 0-4.54-7.998 4.888 4.888 0 0 1-2.701 5.365l-.12 2.066 1.482 1.483-1.483 1.482.989.989-.989.988.12 1.857L12 20.328l-2.096-2.096V9.367A4.89 4.89 0 0 1 7.2 4zm3.4 6.543v6.99h.7v-6.99z"),
};

type Size = 26 | 28 | 32 | 36 | 44;

/** A password manager's mark on its tile. Decoration: what it stands beside names it. */
export function ManagerMark(props: { provider: VaultProvider; size?: Size }): JSX.Element {
  return (
    <span class="um-int-ic vt-mk" data-provider={props.provider} data-size={String(props.size ?? 32)} aria-hidden="true">
      <IconGlyph def={MANAGER_MARKS[props.provider]} />
    </span>
  );
}
/** A manager's mark alone, in a line of words (a list's Source column). */
export function ManagerGlyph(props: { provider: VaultProvider }): JSX.Element {
  return (
    <span class="vt-gl" data-provider={props.provider} aria-hidden="true">
      <IconGlyph def={MANAGER_MARKS[props.provider]} />
    </span>
  );
}

/** Whose mark a login wears, by the exact domain it signs in to (or one under it): the integration's icon by its id. */
const SITES: Readonly<Record<string, string>> = {
  "github.com": "github", "gitlab.com": "gitlab", "figma.com": "figma", "linear.app": "linear", "notion.so": "notion", "notion.com": "notion", "slack.com": "slack",
  "cloudflare.com": "cloudflare", "vercel.com": "vercel", "netlify.com": "netlify", "heroku.com": "heroku", "digitalocean.com": "digitalocean", "hetzner.com": "hetzner-cloud", "vultr.com": "vultr", "linode.com": "linode", "fly.io": "flyctl", "railway.com": "railway", "railway.app": "railway",
  "aws.amazon.com": "aws", "azure.com": "azure", "cloud.google.com": "gcp", "google.com": "google-workspace", "supabase.com": "supabase", "neon.tech": "neon", "planetscale.com": "planetscale", "tailscale.com": "tailscale", "docker.com": "docker",
  "grafana.com": "grafana", "pagerduty.com": "pagerduty", "betterstack.com": "better-stack",
  "stripe.com": "stripe", "paypal.com": "paypal", "mercury.com": "mercury", "brex.com": "brex", "ramp.com": "ramp", "xero.com": "xero", "intuit.com": "quickbooks", "shopify.com": "shopify",
  "hubspot.com": "hubspot", "intercom.com": "intercom", "atlassian.com": "jira", "atlassian.net": "jira", "todoist.com": "todoist", "telegram.org": "telegram", "uber.com": "uber", "fastmail.com": "fastmail", "webflow.com": "webflow", "huggingface.co": "huggingface", "perplexity.ai": "perplexity", "elevenlabs.io": "elevenlabs",
};
/** Under a service's own domain, but where its customers run what they like: anyone's site, never the service's. */
const TENANTS = ["up.railway.app", "cloudapp.azure.com"];
/** The service a host is of: the host itself, or a parent of it, named exactly. */
export function siteOf(host: string): string | null {
  const at = host.toLowerCase().replace(/\.$/, "");
  if (TENANTS.some((t) => at === t || at.endsWith(`.${t}`))) return null;
  const parts = at.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const id = SITES[parts.slice(i).join(".")];
    if (id && INTEGRATION_ICONS[id]) return id;
  }
  return null;
}

const KIND_GLYPH = KIND_ICON;

/** Services known by name alone, beside those a login's site is known by (`SITES`). */
const NAMED_ALSO = ["resend", "sentry", "posthog", "datadog", "airtable", "asana", "clickup", "zoom", "firebase", "netlify", "launchdarkly", "mixpanel", "amplitude", "replicate", "dropbox", "trello", "miro", "canva", "zendesk", "klaviyo", "splunk", "honeycomb", "buildkite", "circleci", "openbao"] as const;
/** The first word of a name, and the service it is: every service's own id where that is one word, and these. */
const NAMED: ReadonlyMap<string, string> = new Map([
  ...[...Object.values(SITES), ...NAMED_ALSO].filter((id) => /^[a-z0-9]+$/.test(id)).map((id) => [id, id] as const),
  ["amazon", "aws"], ["s3", "aws"], ["google", "google-workspace"], ["hetzner", "hetzner-cloud"], ["hugging", "huggingface"], ["fly", "flyctl"],
]);
/** The service a key, a plain secret or a one-time code is for, as its owner named it. A card and a login never: a card is no service's, and a login says its site. */
export function namedOf(e: Pick<VaultEntry, "kind" | "label" | "name">): string | null {
  if (e.kind === "password" || e.kind === "card") return null;
  const id = NAMED.get((e.label || e.name).toLowerCase().split(/[^a-z0-9]+/).find(Boolean) ?? "");
  return id && INTEGRATION_ICONS[id] ? id : null;
}

/** An entry's mark on its tile: the service it is for where its icon is ours to draw, else its kind's glyph. */
export function EntryMark(props: { entry: VaultEntry; size?: Size }): JSX.Element {
  const site = createMemo(() => (props.entry.kind === "password" ? (entryHosts(props.entry).map(siteOf).find(Boolean) ?? null) : namedOf(props.entry)));
  return (
    <span class={site() ? "um-int-ic vt-mk vt-site" : "um-int-ic vt-mk"} data-size={String(props.size ?? 32)} aria-hidden="true">
      <Show when={site()} fallback={<Ic i={KIND_GLYPH[props.entry.kind]} class="u-ic" />}>
        {(id) => <IconGlyph def={INTEGRATION_ICONS[id()]!} />}
      </Show>
    </span>
  );
}
