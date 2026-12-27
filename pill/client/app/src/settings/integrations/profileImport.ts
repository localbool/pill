// Settings → Integrations, a way in set up in one click from another integration's connected profile
// (`auth.providers[].import_from`): Calendar & Contacts from Email's iCloud password, or from Google Workspace's own
// Google client. The sheet copies the values that are not secret, the hub or the machine the secret itself
// (`profileImport`); no secret ever reaches this screen. What is here is pure, for SetupSheet.tsx and SetupKinds.tsx and
// their tests: which connected profiles a way may be set up from on the machines there are, and when a refusal means
// the copied secret was made for less than this way needs.

import { entryOf, hubSignIn, machineName, profileMachine } from "./catalog";
import type { ConnectionRow, Entry, Machine, ProfileRow, RawImport, RawWay } from "./types";

/** A connected profile a way can be set up from. */
export interface ImportSource {
  profile: ProfileRow;
  /** The integration it is a profile of. */
  from: Entry;
  /** This way's values, copied from it. */
  fields: Record<string, string>;
  /** The machine that keeps its secret, which copies it there and nowhere else; "" where the hub does the copying. */
  node: string;
  /** What it is called: its account, else its name. */
  account: string;
  /** That machine's name, where there is more than one to tell apart; else "". */
  machine: string;
  /** Said where the vendor refuses what was copied. */
  hint: string;
}

/** What a way says it can be set up from: its secrets' names alone, however the answer gave them. */
export const importRules = (w: RawWay | undefined): RawImport[] => (Array.isArray(w?.import_from) ? w.import_from.filter((r) => !!r?.integration_id) : []);

/** A profile's way in, as a rule names it: none where its integration has one. */
const wayOf = (from: Entry, p: ProfileRow): RawWay | undefined => {
  const ways = from.setup.providers ?? [];
  return ways.length ? ways.find((w) => w.id === (p.provider || from.setup.legacy_provider)) : from.setup;
};

/**
 * The connected profiles `way` can be set up from, in the manifest's order. One signed in, with every value the way
 * copies. One whose secret its machine keeps is offered only where this profile can be put on that machine too: it is
 * connected, and it is the one this integration is on already (`fixed`) or one it may be put on (`can`).
 */
export function importSources(o: {
  way: RawWay | undefined;
  catalog: readonly Entry[];
  profiles: readonly ProfileRow[];
  connections: readonly ConnectionRow[];
  machines: readonly Machine[];
  /** The machine this profile goes on, where it cannot be changed; "" where it can. */
  fixed: string;
  /** Whether this integration may run on a machine (`eligible`). */
  can: (node: string) => boolean;
}): ImportSource[] {
  const out: ImportSource[] = [];
  for (const rule of importRules(o.way)) {
    const from = entryOf(o.catalog, rule.integration_id);
    if (!from) continue;
    const k = o.connections.find((c) => c.integration_id === from.id);
    for (const profile of o.profiles.filter((p) => p.integration_id === from.id)) {
      const theirs = wayOf(from, profile);
      if (!theirs || (theirs.id ?? "") !== (rule.provider_id ?? "")) continue;
      const hubKeeps = from.tier === "remote" || hubSignIn(theirs);
      // Never checked says nothing against a password its machine keeps; a sign-in the hub keeps is there or it is not.
      if (profile.auth_state !== "ok" && (hubKeeps || profile.auth_state !== "unchecked")) continue;
      const fields = Object.fromEntries(Object.entries(rule.fields ?? {}).map(([own, their]) => [own, (profile.fields?.[their] ?? "").trim()]));
      if (Object.values(fields).some((v) => !v)) continue;
      const node = hubKeeps ? "" : profileMachine(k, profile);
      if (!hubKeeps && (!node || !o.can(node) || (o.fixed && o.fixed !== node))) continue;
      out.push({
        profile,
        from,
        fields,
        node,
        account: profile.account_label || profile.fields?.email || profile.name,
        machine: node && o.machines.length > 1 ? machineName(o.machines, node) : "",
        hint: rule.scope_mismatch_hint ?? "",
      });
    }
  }
  return out;
}

/** What a source is drawn from, as one word: the same rows read again (each beat of the machines' health) are no change. */
const drawnAs = (s: ImportSource): string => JSON.stringify([s.profile.id, s.from.id, s.fields, s.node, s.account, s.machine, s.hint]);
export const sameSources = (a: readonly ImportSource[], b: readonly ImportSource[]): boolean => a.length === b.length && a.every((s, i) => drawnAs(s) === drawnAs(b[i]!));

/** The vendor's site refused the user name or password, as the machine's own check says it (HTTP 401 or 403). */
export const refusedSignIn = (reason: string): boolean => /\bHTTP 40[13]\b/.test(reason);
