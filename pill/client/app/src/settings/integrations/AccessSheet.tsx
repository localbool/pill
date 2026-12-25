// Settings → Integrations: a place's access (INTEGRATIONS_UNIFIED_SPEC 7.4; the preview's `int-4-sheets.js`, the
// place sheet), and the words and writes every page of Surface C shares about who may use what.
//
// A place (a project, or Personal & Home) is given an integration in one of two forms. Named profiles: only the ones
// picked for it, each at its own level there, never past the profile's own. Or the whole integration ("Every
// profile"): every profile at one level, and the ones added later too. The switch is the form. A choice applies at
// once, as on a settings page; the foot is one primary, "Done". Turning the switch off brings back what each profile
// was given by name, since the named grants are sent along with the whole-integration form and kept.
//
// A tool with no profiles has one choice per place: no access, or the level it may use there.
//
// Every level this sheet sends is one the integration offers (`runtime.capability_tiers`): the hub refuses any other
// (`fix/enforce-capability-tiers`). A place given access before that rule may still hold a level the integration does
// not offer (`standard` on a read-only tool), so what is kept is held to the offered levels as it is read and as it is
// sent again (`clampOffered`): only ever down, as the hub's own `clamp_to_offered` holds it. A kept level under every
// offered one (`read_only` on a tool that offers only `standard`) gives nothing there, so it is dropped, never raised.

import { For, Show, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Btn, Sheet } from "../../kit";
import { LChoice, LSwitch } from "../Form";
import type { Wrote } from "../Form";
import { LRows } from "../DetailParts";
import { useModel } from "../../model";
import { plainWords } from "../../shell/refusals";
import { str } from "../../ui";
import { integrationRows, setAccess } from "./api";
import type { Answer } from "./api";
import { LEVEL_WORD, accessOf, accessSays, least, policyFor, rankOf } from "./catalog";
import type { AccessPolicyRow, Level, Place, ProfileRow } from "./types";

/** "No access", as a choice's value. */
export const NONE = "none";
/** "No limit", as a choice's value: the profile's own level holds. */
export const FULL = "full";

/** A place as these pages name it. */
export interface PlaceRef {
  place: Place;
  key: string;
  name: string;
}

export const HOME_NAME = "Personal & Home";

/** Every place an integration may be given to: each live project, then Personal & Home. */
export function usePlaces(): () => PlaceRef[] {
  const m = useModel();
  return createMemo(() => [
    ...m
      .projects()
      .filter((p) => !p.archived && str(p.state) !== "archived" && str(p.id))
      .map((p) => ({ place: { kind: "project", project: str(p.id) } as Place, key: str(p.id), name: str(p.name) || "A project" })),
    { place: { kind: "home" } as Place, key: "home", name: HOME_NAME },
  ]);
}

/** A level as a choice's option. */
export const levelOption = (l: Level) => ({ value: l, name: LEVEL_WORD[l] });

/** The levels a profile may be given in a place: what the integration offers, never past the profile's own. */
export function levelsUpTo(offered: readonly Level[], own: Level | undefined): Level[] {
  if (!own) return [...offered];
  return offered.filter((l) => rankOf(l) <= rankOf(own));
}

/** The top a place's whole-integration form starts at: the highest offered (Admin of three, Standard of two); none offered: Standard. */
export const wholeStart = (offered: readonly Level[]): Level => (offered.length ? offered.reduce((a, b) => (rankOf(b) > rankOf(a) ? b : a)) : "standard");

/**
 * A level held to what the integration offers, only ever down (the hub's `clamp_to_offered`): kept where offered; else
 * the highest offered under it; else none, since nothing that small may be given (never raised). Where it offers no
 * levels (nothing to sign in to), the level as it is.
 */
export function clampOffered(offered: readonly Level[], level: Level | undefined): Level | undefined {
  const l = level ?? "standard";
  if (!offered.length || offered.includes(l)) return l;
  const under = offered.filter((t) => rankOf(t) <= rankOf(l));
  return under.length ? under.reduce((a, b) => (rankOf(b) > rankOf(a) ? b : a)) : undefined;
}

/**
 * A place's whole-integration form, for a write that keeps it: its level held down to an offered one. A legacy level
 * under every offered one gave nothing, so it is written as the named form (which it was in effect), never raised.
 */
export function wholeOf(policy: AccessPolicyRow | undefined, offered: readonly Level[]): { all_profiles: boolean; max_capability_tier: Level } {
  const top = policy?.max_capability_tier ? clampOffered(offered, policy.max_capability_tier) : wholeStart(offered);
  return top ? { all_profiles: !!policy?.all_profiles, max_capability_tier: top } : { all_profiles: false, max_capability_tier: wholeStart(offered) };
}

/** The level a place's policy holds a profile to, by name ("none" where the place was not given it by name, or its level gives nothing). */
export function namedLevel(policy: AccessPolicyRow | undefined, p: ProfileRow, offered: readonly Level[] = []): Level | typeof NONE {
  const g = (policy?.profiles ?? []).find((x) => x.profile === p.id);
  if (!g) return NONE;
  return clampOffered(offered, least((p.capability_tier ?? "standard") as Level, (g.max_capability_tier ?? p.capability_tier ?? "standard") as Level)) ?? NONE;
}

/**
 * The named grants with one profile's changed: given at a level, or taken (`NONE`). A level at or above the profile's
 * own is stored as the profile's own, so it follows the profile down when the profile is lowered.
 */
export function grantsWith(
  policy: AccessPolicyRow | undefined,
  p: ProfileRow,
  level: Level | typeof NONE,
  offered: readonly Level[] = [],
  profiles: readonly Pick<ProfileRow, "id" | "capability_tier">[] = [],
): Array<{ profile: string; max_capability_tier: Level }> {
  const rest = grantsOf(policy, offered, profiles).filter((g) => g.profile !== p.id);
  if (level === NONE) return rest;
  const own = clampOffered(offered, (p.capability_tier ?? "standard") as Level);
  const at = own && clampOffered(offered, rankOf(level) >= rankOf(own) ? own : level);
  return at ? [...rest, { profile: p.id, max_capability_tier: at }] : rest;
}

/**
 * The named grants as they stand, for a write that keeps them: each held down to its profile's own level first (the hub
 * refuses a place a profile past its own tier, and a legacy grant may be: `admin` on a read-only profile), then to the
 * offered levels; one whose level is under every offered one (it gives nothing) left out rather than raised.
 * `profiles`: the integration's profiles, by id, with their own levels; a grant whose profile is not among them is
 * held to the offered levels alone.
 */
export const grantsOf = (
  policy: AccessPolicyRow | undefined,
  offered: readonly Level[] = [],
  profiles: readonly Pick<ProfileRow, "id" | "capability_tier">[] = [],
): Array<{ profile: string; max_capability_tier: Level }> =>
  (policy?.profiles ?? []).flatMap((g) => {
    const raw = (g.max_capability_tier ?? "standard") as Level;
    const own = profiles.find((p) => p.id === g.profile)?.capability_tier as Level | undefined;
    const at = clampOffered(offered, own ? least(own, raw) : raw);
    return at ? [{ profile: g.profile, max_capability_tier: at }] : [];
  });

/** A write's answer as a row says it: `true`, or the refusal in plain words. */
export const wroteOf = (a: Answer, fallback = "Not saved"): Wrote => (a.ok ? true : plainWords(a.reason, fallback) || fallback);

/**
 * One profile's access in a place, changed, keeping everything else the place was given (each other grant held to its
 * profile's own level, from `profiles`).
 */
export function setProfileAccess(
  integration: string,
  place: Place,
  policy: AccessPolicyRow | undefined,
  p: ProfileRow,
  level: Level | typeof NONE,
  offered: readonly Level[],
  profiles: readonly Pick<ProfileRow, "id" | "capability_tier">[] = [],
): Promise<Answer> {
  return setAccess({ place, integration_id: integration, ...wholeOf(policy, offered), profiles: grantsWith(policy, p, level, offered, profiles) });
}

export interface AccessSheetProps {
  open: boolean;
  onClose: () => void;
  /** The integration (or plugin) id and its name. */
  integration: string;
  name: string;
  /** The levels it offers; [] where there is no account. */
  levels: readonly Level[];
  profiles: readonly ProfileRow[];
  place: PlaceRef;
  /** The place's row as it is drawn when the sheet closes: a change made here may have moved it. */
  returnTo?: () => HTMLElement | null;
}

/** "GitHub in Atlas": which of its profiles the place may use, and how far each goes there. */
export function AccessSheet(props: AccessSheetProps): JSX.Element {
  const rows = integrationRows();
  const policy = () => policyFor(rows.policies(), props.place.place, props.integration);
  const offered = () => [...props.levels] as Level[];
  // The whole-integration form as it is in effect: a legacy level under every offered one gives nothing.
  const top = () => wholeOf(policy(), offered()).max_capability_tier;
  const whole = () => wholeOf(policy(), offered()).all_profiles;
  // A level under every offered one is held to the lowest offered, never raised to the whole form's highest start.
  const write = (all: boolean, max: Level, profiles = grantsOf(policy(), offered(), props.profiles)) =>
    setAccess({ place: props.place.place, integration_id: props.integration, all_profiles: all, max_capability_tier: clampOffered(offered(), max) ?? offered()[0] ?? "standard", profiles }).then((a) => wroteOf(a));

  // A tool with no profiles: the place may use it, at a level, or not at all.
  const toolValue = () => (whole() ? (offered().length ? top() : "on") : NONE);
  const toolOptions = () => [{ value: NONE, name: "No access" }, ...(offered().length ? offered().map(levelOption) : [{ value: "on", name: "Allowed" }])];
  const setTool = (v: string) => (v === NONE ? write(false, top(), []) : write(true, (offered().length ? v : top()) as Level, []));

  return (
    <Sheet open={props.open} title={`${props.name} in ${props.place.name}`} onClose={props.onClose} returnTo={props.returnTo} class="um-int-sheet" foot={<Btn kind="pri" onClick={() => props.onClose()}>Done</Btn>}>
      <div class="um-int-setup um-int-acc-sh">
        <Show
          when={props.profiles.length}
          fallback={
            <LRows label={`${props.name} in ${props.place.name}`}>
              <LChoice name="Access" value={toolValue()} options={toolOptions()} onChange={setTool} />
            </LRows>
          }
        >
          <LRows label="The form of access">
            <LSwitch name="Every profile" line="And the ones you add later" checked={whole()} onChange={(on) => write(on, on ? wholeStart(offered()) : top())} />
          </LRows>
          <div class="um-int-group">
            <Show
              when={whole()}
              fallback={
                <LRows label="Profiles">
                  <For each={[...props.profiles]} keyed={(p) => p.id}>
                    {(p) => (
                      <LChoice
                        name={p().name}
                        line={who(p())}
                        value={namedLevel(policy(), p(), offered())}
                        options={[{ value: NONE, name: "No access" }, ...levelsUpTo(offered(), p().capability_tier).map(levelOption)]}
                        onChange={(v) => setProfileAccess(props.integration, props.place.place, policy(), p(), v as Level | typeof NONE, offered(), props.profiles).then((a) => wroteOf(a))}
                      />
                    )}
                  </For>
                </LRows>
              }
            >
              <LRows label="Level">
                <LChoice name="Level" line="No profile goes past its own" value={top()} options={offered().map(levelOption)} onChange={(v) => write(true, v as Level)} />
              </LRows>
            </Show>
          </div>
        </Show>
      </div>
    </Sheet>
  );
}

/** A place's access to something with no profiles: "Allowed" where it offers no levels, else as `accessSays` has it. */
export const toolAccessSays = (policy: AccessPolicyRow | undefined, levels: readonly Level[]): string =>
  !policy?.all_profiles ? "No access" : levels.length ? accessSays(policy, []) : "Allowed";

/** A profile's account, for the line under its name: said only where it says more than the name does. */
export const who = (p: Pick<ProfileRow, "name" | "account_label">): string => (p.account_label && p.account_label.toLowerCase() !== p.name.toLowerCase() ? p.account_label : "");

/** The places that may use an integration now: given a profile by name or the whole of it. */
export function placesUsing(places: readonly PlaceRef[], policies: readonly AccessPolicyRow[], integration: string, profiles: readonly ProfileRow[]): PlaceRef[] {
  return places.filter((pl) => {
    const pol = policyFor(policies, pl.place, integration);
    if (!pol) return false;
    if (pol.all_profiles) return true;
    return profiles.length ? accessOf(pol, profiles).length > 0 : false;
  });
}

/** A place's key and name, from its key alone (a routine's scope). */
export const placeName = (places: readonly PlaceRef[], key: string): string => places.find((p) => p.key === key)?.name ?? (key === "home" ? HOME_NAME : "");
