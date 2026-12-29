// What removing a harness clears, read before it is removed (r1 contract, "Cascade on removal"): the models only it
// runs go, and with them every role's model or fallback, the model new work starts on, the Assistant's model,
// Dictation's cleanup and any thread that names one of them or the harness itself. Pure, so the tests import it.

import "../i18n/catalogs/en/settings";
import { t } from "../i18n/t";

type Row = Record<string, unknown>;

const str = (v: unknown) => (typeof v === "string" ? v : "");
/** `Claude Code`, `claude-code` and `claude_code` are one harness. */
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const same = (a: string, b: string) => !!a && !!b && squash(a) === squash(b);

/** The harnesses a model runs in, by name. */
const harnessesOf = (m: Row) => [...new Set((((m.names as Row | undefined)?.harnesses as Row[] | undefined) ?? []).map((n) => str(n.harness)).filter(Boolean))];

/** The models only this harness runs: removing it takes them with it (the hub prunes them). */
export function onlyIn(models: Row[], harness: string): string[] {
  return models
    .filter((m) => {
      const hs = harnessesOf(m);
      return hs.length > 0 && hs.every((h) => same(h, harness));
    })
    .map((m) => str(m.name));
}

/** A model setting (`{model, harness}`, or a bare name), as its two parts. */
const parts = (setting: unknown): { model: string; harness: string } =>
  typeof setting === "string" ? { model: setting, harness: "" } : { model: str((setting as Row | null | undefined)?.model), harness: str((setting as Row | null | undefined)?.harness) };

export interface HarnessCascade {
  /** The models that go with it. */
  models: string[];
  /** What loses its model, in plain words, each once. */
  cleared: string[];
  /** Running threads that lose their model or harness. */
  running: number;
}

/** What removing `harness` clears, as the hub's cascade does it. Nothing to say: every list empty, `running` 0. */
export function harnessCascade(
  harness: string,
  of: { models: Row[]; roles: Row[]; workspace: Row | undefined; dictation: Row | null | undefined; threads: Row[]; project: (id: string) => string },
): HarnessCascade {
  const models = onlyIn(of.models, harness);
  const gone = new Set(models);
  /** Whether a setting names a gone model, or the harness (`byHarness`: the hub clears that too). */
  const hit = (setting: unknown, byHarness: boolean) => {
    const p = parts(setting);
    return (!!p.model && gone.has(p.model)) || (byHarness && same(p.harness, harness));
  };
  const cleared: string[] = [];
  for (const r of of.roles) {
    const role = str(r.name) || t("settings.auth.role");
    const scope = (r.scope ?? {}) as Row;
    const named = scope.kind === "project" && str(scope.project) ? t("settings.auth.in", { role, project: of.project(str(scope.project)) }) : role;
    if (hit(r.model, false)) cleared.push(t("settings.harnessCascade.sModel", { named }));
    else if (((r.fallbacks as Row[] | undefined) ?? []).some((f) => hit(f, true))) cleared.push(t("settings.harnessCascade.sFallback", { named }));
  }
  const ws = of.workspace;
  if (ws && hit(ws.default_model, true)) cleared.push(t("settings.harnessCascade.modelNewWorkStarts"));
  if (ws && hit(ws.assistant_model, true)) cleared.push(t("settings.harnessCascade.assistantsModel"));
  const cleanup = (of.dictation?.cleanup ?? {}) as Row;
  if (cleanup.enabled && (gone.has(str(cleanup.model)) || same(str(cleanup.harness), harness))) cleared.push(t("settings.harnessCascade.dictationCleanup"));
  const running = of.threads.filter(
    (t) =>
      t.state === "running" &&
      ((!!str(t.model) && gone.has(str(t.model))) || same(str(t.harness), harness) || ((t.granted_models as Row[] | undefined) ?? []).some((g) => hit(g, true))),
  ).length;
  return { models, cleared: [...new Set(cleared)], running };
}

/** Whether removing it clears anything beyond the harness itself. */
export function clearsAny(c: HarnessCascade): boolean {
  return c.cleared.length > 0 || c.running > 0;
}
