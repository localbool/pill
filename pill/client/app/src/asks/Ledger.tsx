// The open ask's brief as a ledger (Asks v2, slice 4): one label column of 112px and the agent's words beside it on one
// reading axis, at most 620px, at reading size in the text colour, never greyed and never cut. In order: Updated (only
// when the asker changed it), Why, "3 questions" (an index, each a way down to its question, only when there are
// several), the parts the agent named under their own names (or About), then what the ask rests on as a second group:
// Measured, Not checked, Plan (each step with its "Stops if"), Attached. Only the rows an ask has. A label stays in view
// while a long row scrolls past it.

import { For, Show, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Words } from "../md/Words";
import { ago, cap, str } from "../ui";
import type { Sink } from "../review/Review";
import { Evidence, attachedWalk } from "./AskAttached";
import { Figures } from "./Figures";
import { AnswerGlance, type Glance } from "./AnswerGlance";
import { KeyFigures, isKeyFigures } from "./KeyFigures";
import { attachmentKeys } from "./attachmentKind";
import { sectionsOf } from "./ledger";
import { withoutViewLead } from "./lead";
import { sameContent } from "./sameContent";
import { agoSaid } from "../hive/agoSaid";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

const UNMEASURED: Record<string, string> = { get projected() { return t("asks.led.projected"); }, get not_checked() { return t("asks.led.notChecked"); }, get pending() { return t("asks.led.pending"); } };

/** A question as the index lists it: its number and its heading; for a bundle's change, `about` it too: its place is the
 *  heading then, and what changes there comes after it (`BundleReview.tsx`). */
export type Indexed = { part: string; n: number; heading: string; about?: string };

/** The questions by number, each a way down to it. */
export function QuestionIndex(props: { questions: readonly Indexed[]; onJump: (part: string, by: "pointer" | "key") => void }): JSX.Element {
  return (
    <ol class="akl-qi">
      <For each={props.questions}>
        {(q) => (
          <li>
            <span class="n num">{q.n}</span>
            <button type="button" class={q.about === undefined ? "lk" : "lk abn-k"} onClick={(e) => props.onJump(q.part, e.detail > 0 ? "pointer" : "key")}>
              <Show when={q.about !== undefined} fallback={q.heading}>
                <bdi class="abn-kp">{q.heading}</bdi>
                <Show when={q.about}>
                  {" "}
                  <bdi class="abn-kq">{q.about}</bdi>
                </Show>
              </Show>
            </button>
          </li>
        )}
      </For>
    </ol>
  );
}

/** The ledger's story: Updated, Why, the questions' index, the parts the agent named. */
/** `told`: the ask's own part says what its context would (a share's terms, as the hub keeps them), so its words are left out. */
/** `noteTo`: where notes on a picture in its words go once opened (the ask's open part, or its thread's draft). */
export function Ledger(props: { ask: Row; id: string; questions: Indexed[]; onJump: (part: string, by: "pointer" | "key") => void; changesOpen?: boolean; told?: boolean; noteTo?: Sink | string | null; glance?: readonly Glance[]; decided?: boolean; send?: JSX.Element; onGlance?: (seen: boolean) => void }): JSX.Element {
  /** Its questions and where each stands (`AnswerGlance`): from two on; decided, before everything else. */
  const glance = () => ((props.glance?.length ?? 0) > 1 ? props.glance! : null);
  const figures = () => ((props.ask.brief ?? {}) as Row).figures as Row[] | undefined;
  const sections = createMemo(() => props.told ? [] : sectionsOf(withoutViewLead(str(((props.ask.brief ?? {}) as Row).context), props.ask.raised)), { equals: sameContent });
  // The ask's context draws the pictures the hub keeps (`Words` `hubImages`); a wiki's only from the ask's own project.
  const project = () => str(props.ask.project) || undefined;
  const updates = createMemo(() => [...((props.ask.updates as Row[] | undefined) ?? [])].reverse());
  const update = () => updates()[0];
  /** The questions' index: from three on, since two stand in view under each other as they are. */
  const indexed = () => !glance() && props.questions.length > 2;
  const when = (at: unknown) => ((x) => x.charAt(0).toUpperCase() + x.slice(1))(agoSaid(ago(Number(at))));
  // The index comes after Why, so the member knows why before what is asked; with no Why, first.
  const why = () => sections().filter((s) => s.label === "Why");
  const rest = () => sections().filter((s) => s.label !== "Why");
  /** A part the asker left unnamed is Why or About (`ledger.ts`), said in the app's language; one it named, as it named it. */
  const partLabel = (label: string) => (label === "Why" ? t("asks.why") : label === "About" ? t("asks.led.about") : label);
  const row = (label: string, body: JSX.Element, cls = "") => (
    <div class={`akl-r${cls ? ` ${cls}` : ""}`}>
      <dt>{label}</dt>
      <dd>{body}</dd>
    </div>
  );
  return (
    <Show when={update() || sections().length || indexed() || glance() || isKeyFigures(figures() ?? [])}>
      <dl class="akl" aria-label={t("asks.led.aboutAsk")}>
        <Show when={props.decided && glance()}>{(g) => row(t("asks.led.decided"), <AnswerGlance rows={g()} onJump={props.onJump} />, "akl-gl")}</Show>
        <Show when={update()}>
          {(u) =>
            row(
              t("asks.updated"),
              <>
                <p class="akl-p">{str(u().reason)}</p>
                <p class="akl-n q num">{when(u().at)}</p>
                {/* Every change its asker made, newest first: what each one did, in a line each. */}
                <details class="aupd akl-ch" open={props.changesOpen}>
                  <summary>{updates().length === 1 ? t("asks.led.whatChanged") : t("asks.led.allChanges", { n: updates().length })}</summary>
                  <ol>
                    <For each={updates()}>
                      {(c) => (
                        <li>
                          <p class="aupd-r">{str(c.reason)}</p>
                          <Show when={Array.isArray(c.summary) && (c.summary as unknown[]).length > 0}>
                            <ul>
                              <For each={(c.summary as unknown[]).map(str)}>{(line) => <li>{line}</li>}</For>
                            </ul>
                          </Show>
                          <span class="q num">{when(c.at)}</span>
                        </li>
                      )}
                    </For>
                  </ol>
                </details>
              </>,
              "akl-up",
            )
          }
        </Show>
        <For each={why()}>{(s, i) => row(partLabel(s.label), <Words text={s.text} id={`${props.id}-why-${i()}`} class="akm akl-w" hubImages project={project()} noteTo={props.noteTo ?? null} />)}</For>
        {/* Never part of what `told` leaves out, which is the context's words: the backing leaves these to this row. */}
        <Show when={isKeyFigures(figures() ?? [])}>{row(t("asks.led.measured"), <KeyFigures figures={figures()!} />, "akl-kf")}</Show>
        <Show when={!props.decided && glance()}>{(g) => row(t("asks.led.questions", { n: g().length }), <>
              <AnswerGlance rows={g()} onJump={props.onJump} onSeen={props.onGlance} />
              {props.send}
            </>, "akl-gl")}</Show>
        <Show when={indexed()}>
          {row(t("asks.led.questions", { n: props.questions.length }), <QuestionIndex questions={props.questions} onJump={props.onJump} />, "akl-ix")}
        </Show>
        <For each={rest()}>{(s, i) => row(partLabel(s.label), <Words text={s.text} id={`${props.id}-s-${i()}`} class="akm akl-w" hubImages project={project()} noteTo={props.noteTo ?? null} />)}</For>
      </dl>
    </Show>
  );
}

/** What the ask rests on, as the ledger's second group: Measured, Not checked, Plan, Attached. Only the rows it has. */
export function Backing(props: { ask: Row; id: string; thread: string | null; onPage: (page: string) => void; to: Sink | string | null }): JSX.Element {
  const brief = () => (props.ask.brief ?? {}) as Row;
  /** Those read large under Why (`KeyFigures`) are not said again here. */
  const figures = () => ((all) => (isKeyFigures(all) ? [] : all))((brief().figures as Row[] | undefined) ?? []);
  const plan = () => (brief().plan as Row[] | undefined) ?? [];
  const unmeasured = () => (brief().not_measured as Row[] | undefined) ?? [];
  const attached = () => (props.ask.attachments as Row[] | undefined) ?? [];
  /** Those that open over the ask are stepped through from any one of them. */
  const walk = attachedWalk();
  return (
    <Show when={figures().length || plan().length || unmeasured().length || attached().length}>
      <dl class="akl akl-bk" aria-label={t("asks.led.rests")}>
        <Show when={figures().length}>
          <div class="akl-r">
            <dt>{t("asks.led.measured")}</dt>
            <dd>
              <Figures figures={figures()} caption={t("asks.led.measured")} class="akl-fg" />
            </dd>
          </div>
        </Show>
        <Show when={unmeasured().length}>
          <div class="akl-r">
            <dt>{t("asks.led.notChecked")}</dt>
            <dd>
              <ul class="akl-nm">
                <For each={unmeasured()}>
                  {(u) => (
                    <li>
                      {/* The row says Not checked already: only what says more has a word of its own. */}
                      <Show when={str(u.kind) !== "not_checked"}>
                        <b>{UNMEASURED[str(u.kind)] ?? cap(str(u.kind).replace(/_/g, " "))}</b>{" "}
                      </Show>
                      {str(u.text)}
                    </li>
                  )}
                </For>
              </ul>
            </dd>
          </div>
        </Show>
        <Show when={plan().length}>
          <div class="akl-r">
            <dt>{t("asks.led.plan")}</dt>
            <dd>
              <ol class="akl-pl">
                <For each={plan()}>
                  {(step, i) => (
                    <li>
                      <span class="n num">{i() + 1}</span>
                      <div>
                        <p>{str(step.text)}</p>
                        <Show when={str(step.stops_if)}>
                          <p class="q akl-st">{/^stops/i.test(str(step.stops_if)) ? str(step.stops_if) : t("asks.led.stopsIf", { what: str(step.stops_if) })}</p>
                        </Show>
                      </div>
                    </li>
                  )}
                </For>
              </ol>
            </dd>
          </div>
        </Show>
        <Show when={attached().length}>
          <div class="akl-r">
            {/* Its own class: the label's padding rules end on it, never on a bare `dt` right of a `:has()` (css-has-perf.test.mjs). */}
            <dt class="akl-atk">{t("asks.attached")}</dt>
            <dd>
              <ul class="lge akl-at">
                <For each={attachmentKeys(attached())} keyed={(e) => e.key}>
                  {(e) => <Evidence item={e().item} thread={props.thread} onPage={props.onPage} to={props.to} n={e().n} of={attached().length} walk={walk} />}
                </For>
              </ul>
            </dd>
          </div>
        </Show>
      </dl>
    </Show>
  );
}
