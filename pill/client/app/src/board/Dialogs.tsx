// Making a channel on the board, its path checked as it is typed. Not a post.

import { Show, createEffect, createSignal, untrack } from "solid-js";
import type { Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/solid/dialog";
import { the } from "../sync";
import { PATH_RULE, pathProblem } from "./words";
import { plainReason } from "../attach/format";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/board";

async function said(sent: { answer: Promise<{ ok: boolean; reason?: string }> }): Promise<string | null> {
  const answer = await sent.answer;
  return answer.ok ? null : plainReason(answer.reason, t("board.notMade"));
}

/** Where focus goes when a dialog closes: the button it was opened from, while it is on the page. */
const back = (from?: () => HTMLElement | null) => () => {
  const el = from?.();
  return el?.isConnected ? el : null;
};

export function NewChannel(props: { project: string; open: Accessor<boolean>; setOpen: (o: boolean) => void; from?: () => HTMLElement | null; prefill: string; known: Accessor<Set<string>>; made: (path: string) => void }): JSX.Element {
  const [path, setPath] = createSignal("", { ownedWrite: true });
  const [topic, setTopic] = createSignal("", { ownedWrite: true });
  const [refused, setRefused] = createSignal("", { ownedWrite: true });
  const [busy, setBusy] = createSignal(false, { ownedWrite: true });
  const clean = (v: string) => v.trim().replace(/^#/, "").toLowerCase();
  const problem = (raw: string) => {
    const v = clean(raw);
    if (!v || v.endsWith("/")) return "";
    const why = pathProblem(v);
    if (why) return why;
    if (props.known().has(v)) return t("board.exists", { path: v });
    return "";
  };
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    const raw = (form.elements.namedItem("path") as HTMLInputElement).value;
    const v = clean(raw);
    const why = !v || v.endsWith("/") ? PATH_RULE() : problem(raw);
    if (why) return setRefused(why);
    setBusy(true);
    const no = await said(the().boardCreateChannel(props.project, v, (form.elements.namedItem("topic") as HTMLInputElement).value.trim()));
    setBusy(false);
    if (no) return setRefused(no);
    props.setOpen(false);
    props.made(v);
  };
  const hint = () => refused() || problem(path());
  createEffect(
    () => props.open(),
    (o) => {
      if (!o) return;
      setPath(untrack(() => props.prefill));
      setTopic("");
      setRefused("");
    },
  );
  return (
    <Dialog
      open={props.open()}
      onOpenChange={(o: boolean) => props.setOpen(o)}
    >
      <DialogBackdrop class="ab-veil" />
      <DialogContent class="ab-dlg" initialFocus="#ab-ch-path" finalFocus={back(props.from)}>
        <form class="ab-form" onSubmit={(e) => void submit(e)} novalidate>
          <DialogTitle class="ab-dt">{t("board.newChannel")}</DialogTitle>
          <label class="ab-fld">
            <span>{t("board.path")}</span>
            <input
              id="ab-ch-path"
              name="path"
              class="ab-mono"
              placeholder="dev/billing"
              autocomplete="off"
              autocorrect="off"
              spellcheck="false"
              value={path()}
              aria-invalid={hint() ? "true" : "false"}
              aria-describedby="ab-ch-hint"
              onInput={(e) => {
                setPath(e.currentTarget.value);
                setRefused("");
              }}
            />
            <span id="ab-ch-hint" class={hint() ? "ab-err" : "ab-hint"} aria-live="polite">
              {hint()}
            </span>
          </label>
          <label class="ab-fld">
            <span>{t("board.topic")}</span>
            <input name="topic" maxlength={280} autocomplete="off" value={topic()} onInput={(e) => setTopic(e.currentTarget.value)} />
          </label>
          <div class="ab-acts end">
            <DialogClose class="ab-btn sec" type="button">
              {t("board.w.cancel")}
            </DialogClose>
            <button type="submit" class="ab-btn inv" disabled={busy()}>
              {t("board.create")}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
