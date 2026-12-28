// A role the hub will not remove yet: what still holds it (its threads, the tasks held for it, or an approval a project
// hands it), the threads by name to go and settle, and the one thing that can be done now, turning its auto start off,
// so the hub starts nothing more in it. The hub decides: this is drawn only once it has refused, from its own words.

import { For, Show, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Confirm } from "../kit/Sheet";
import { hashOf } from "../route";
import { useAct } from "../settings/Form";
import { useRows } from "../sync";
import { Ic, cap, str } from "../ui";
import { startsItself } from "./capacity";
import type { Held } from "./facts";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/roles";

/** Threads named before the rest are a count. */
const NAMED = 5;

export function StillUsed(props: { role: Row; project: string; held: Held; close: () => void }): JSX.Element {
  const label = () => cap(str(props.role.name));
  const { why, busy, act } = useAct(t("roles.w.notChanged"));
  const all = useRows("thread", () => (props.held.kind === "threads" ? { kind: "thread", where: { project: props.project, role: str(props.role.id) } } : null));
  const threads = createMemo(() => all().filter((t) => t.state !== "archived"));
  const fact = (): [string, string] => {
    const h = props.held;
    return h.kind === "threads" ? [t("roles.w.threads"), String(h.n)] : h.kind === "tasks" ? [t("roles.tasksHeld"), String(h.n)] : [t("roles.canApprove"), h.gate];
  };
  const rest = () => (props.held.kind === "threads" ? props.held.n - Math.min(NAMED, threads().length) : 0);
  return (
    <Confirm
      open
      title={t("roles.stillUsed", { role: label() })}
      lead=""
      // Drawn ahead, auto start is off before the hub has answered: the action stays, busy, until it has.
      ok={busy() || startsItself(props.role) ? t("roles.autoOffDo") : ""}
      safe={t("roles.w.close")}
      busy={busy()}
      why={why()}
      onOk={() => void act("role.update", { role: str(props.role.id), auto_dispatch: false }).then((ok) => ok && props.close())}
      onCancel={props.close}
    >
      <div class="rp-held">
        <p>
          <span>{fact()[0]}</span>
          <b class="num">{fact()[1]}</b>
        </p>
        <Show when={threads().length > 0}>
          <ul aria-label={t("roles.threadsIn", { role: label() })}>
            <For each={threads().slice(0, NAMED)} keyed={(t) => str(t.id)}>
              {(x) => (
                <li>
                  <a href={hashOf({ project: props.project, screen: { kind: "thread", id: str(x().id) } })}>
                    <span>{str(x().title) || t("roles.w.untitled")}</span>
                    <Ic i="i-chev" class="ic s" />
                  </a>
                </li>
              )}
            </For>
            <Show when={rest() > 0}>
              <li class="rp-held-m num">{t("roles.nMore", { n: rest() })}</li>
            </Show>
          </ul>
        </Show>
        <p>
          <span>{t("roles.autoStart")}</span>
          <b>{startsItself(props.role) ? t("roles.w.on") : t("roles.w.off")}</b>
        </p>
      </div>
    </Confirm>
  );
}
