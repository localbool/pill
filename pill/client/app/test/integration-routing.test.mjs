// Built-in Integration Routing is removed (ask_01MAEVZ66A72XBWT3GDZJCTFD4, standing rule: Integration Settings =
// Access only). Settings governs whether a project (or Personal & Home) may use an integration's account or profile,
// and at what level; which repository, app, team, account or card a project uses belongs in its wiki and rules. This
// guards against routing creeping back: no `integration.set_routing`, no routing module, no routing section, sheet
// fields, chips or styles, and Stripe Link's wallet kept whole. Read from the sources; no page.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (rel) => asEnglish(readFileSync(resolve(SRC, rel), "utf8"));
/** A file's source without its comments. */
const code = (rel) => source(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

/** Every source file under `src`. */
function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs|js|css)$/.test(n)) out.push(p);
  }
  return out;
}
const rel = (p) => p.slice(SRC.length + 1);
/** Comments stripped, in code and styles alike. */
const bare = (p) => asEnglish(readFileSync(p, "utf8")).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

test("no client source sends integration.set_routing or names the hub's routing tools", () => {
  for (const p of walk(SRC)) {
    const s = bare(p);
    for (const gone of ['"integration.set_routing"', "integration_routing_get", "integration_routing_set", "routed_payment_method_id", "routed_defaults"]) {
      assert.ok(!s.includes(gone), `${rel(p)} names ${gone}`);
    }
  }
});

test("the routing modules are gone, and nothing draws routing UI or its styles", () => {
  for (const f of ["settings/integrations/RoutingSection.tsx", "settings/integrations/routing.ts", "settings/integrations/routeProfile.ts"]) {
    assert.ok(!existsSync(resolve(SRC, f)), `${f} is removed`);
  }
  const symbols = /\b(RoutingSection|RouteSheet|LinkRoutingFields|PlaceRoutingFields|RoutedChips|RouteChip|setIntegrationRouting|setRouting|routingArgsFor|readRoutes|hasDeclarativeDefaults)\b/;
  const styles = /\.(irt-[a-z-]*|irt|slink-rt[a-z-]*|slink-route|slink-pm-routes)\b|class="(irt|slink-rt|slink-route)/;
  for (const p of walk(SRC).filter((x) => /settings|design/.test(rel(x)))) {
    const s = bare(p);
    assert.doesNotMatch(s, symbols, `${rel(p)} draws routing`);
    assert.doesNotMatch(s, styles, `${rel(p)} styles routing`);
  }
  assert.ok(!code("settings/integrations/StripeLinkWallet.tsx").includes("Card routing"), "no Card routing section");
});

test("a connection row carries no routes, and the Access sheet edits access alone", () => {
  assert.doesNotMatch(code("settings/integrations/types.ts"), /\broutes\?:/);
  const sheet = code("settings/integrations/AccessSheet.tsx");
  assert.doesNotMatch(sheet, /isMcp|routeKey|LINK_ID|Pays with|Default Link account/);
  assert.ok(sheet.includes("setAccess("), "access, and its level, as before");
  for (const f of ["settings/integrations/Detail.tsx", "settings/integrations/PluginDetail.tsx"]) assert.doesNotMatch(code(f), /isMcp=\{/, `${f} tells the sheet nothing of routing`);
  assert.doesNotMatch(code("settings/ProjectParts.tsx"), /line=\{<Routed|isMcpEntry/, "a project's integration row: its access alone");
});

test("Stripe Link's wallet stays whole: accounts, Rename, Set default, Refresh, Add another, Open Link Wallet", () => {
  assert.ok(code("settings/integrations/Detail.tsx").includes("<StripeLinkWallet k={props.k} profiles={profiles()} />"));
  const w = code("settings/integrations/StripeLinkWallet.tsx");
  for (const s of ["export function LinkScopes(", "export function StripeLinkWallet(", "export function StripeLinkProfileWallet(", "function useWallet(", "function Account(", "function Method(", "Rename", "Set default", "Refresh wallet", "Add another Link account", "Open Link Wallet", "walletUpdate(", "walletList("]) {
    assert.ok(w.includes(s), `wallet keeps ${s}`);
  }
  const api = code("settings/integrations/api.ts");
  for (const c of ['"integration.wallet_list"', '"integration.wallet_update"', '"integration.spend_check"']) assert.ok(api.includes(c), c);
});
