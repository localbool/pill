// Answering asks from a list as their rows print them: what one press would send (`answerOf`), and sending it, with one
// toast and one Undo (`answerRows`). Inbox's rows (`NeedsYou.tsx`) and an overview's (`glance/Glance.tsx`) answer the
// same way. Apart from `NeedsYou.tsx` because that screen is a chunk of its own, and an overview is on the first
// screen's path.

import { createSignal } from "solid-js";
import type { Row } from "@pill/sync";
import type { useModel } from "../model";
import { str } from "../ui";
import { faultKindOf } from "./refusalWords";
import { askNotesFor } from "./askNotes";
import { aboutAsk } from "./askToast";
import { moved, showToast, toastText } from "./focusQueue";
import { heldAt } from "./held";
import { openAsk } from "./openAsk";
import { openNotesOf } from "./pageCache";
import { approves, rowAnswer } from "./rowAnswer";
import type { RowAnswer } from "./rowAnswer";
import { sendRow, sendRowNow } from "./sendRow";
import { armSetup, otherAnswer } from "./setupPush";
import type { Settled } from "./sendRow";
import { sayFault, unsay } from "./UndoToast";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

/**
 * What a row's tick would send, as the member's picks and the page notes stand now: a page's notes as read for this
 * ask or later, never a read from before it (another ask's, since changed; `openNotesOf`'s `since`, its `created_rev`).
 */
export function answerOf(a: Row): RowAnswer {
  const id = str(a.id);
  const since = Number(a.created_rev ?? 0);
  // Each part as the member last read it: one rewritten since, though drawn nowhere then, is said as changed (`heldAt`).
  const parts = (a.parts as Row[] | undefined) ?? [];
  const rev = (p: string) => Number(parts.find((x) => str(x.id) === p)?.updated_rev ?? 0);
  return rowAnswer(a, (p) => heldAt(id, p, rev(p)), (page) => openNotesOf(page, since) ?? 0, (p) => askNotesFor(id, p).length);
}

/** The asks whose tick is being answered: their ticks wait until the hub has answered. */
const [answering, setAnswering] = createSignal<ReadonlySet<string>>(new Set(), { ownedWrite: true });

/** An ask's thread title and project name, as the Inbox on screen reads them: its toast says where each ask lives. */
type Names = (a: Row) => { project?: string | null; threadTitle?: string; projectName?: string };
let namesOf: Names = () => ({});
/** The Inbox on screen (the list, the phone's) names asks for their toast. */
export function nameAsksWith(m: ReturnType<typeof useModel>): void {
  namesOf = (a) => {
    const project = m.projectOf(a) || null;
    return {
      // Its thread's project when the ask names none: Open thread goes there, never Home.
      project,
      threadTitle: str(m.askThreads().get(str(a.thread))?.title) || undefined,
      projectName: project ? str(m.projects().find((x) => str(x.id) === project)?.name) || undefined : t("inbox.home"),
    };
  };
}

/**
 * Answers the asks as their rows print them, each on its own, and says so in one toast with one Undo (joining the run
 * of ticks just before it). A row whose answers can go at once (`sendRowNow`) goes in this call: the copy lets it go
 * and the toast is up before the hub answers. One that cannot (a draft in it, an edit or a file that goes first, a
 * rewrite the member has not read) waits for the hub, as before. An ask not taken whole opens, with why said on it,
 * and leaves the toast (`unsay`). One row ticked that makes a proposed project goes on into its Project setup discussion
 * (`setupPush.ts`); several never move the list.
 */
export async function answerRows(asks: Row[]): Promise<void> {
  const plans = asks.flatMap((a) => {
    const r = answerOf(a);
    return r.ok && !answering().has(str(a.id)) ? [{ a, r }] : [];
  });
  if (!plans.length) return;
  const only = plans.length === 1 && plans[0]!.r.ok ? plans[0]! : null;
  const push = only ? armSetup(only.a, only.r.ok ? only.r.parts.map((p) => ({ part: str(p.part.id), value: p.step.how === "answer" ? (p.step.value as Row) : null })) : []) : null;
  if (!only) otherAnswer();
  setAnswering((was) => new Set([...was, ...plans.map((p) => str(p.a.id))]));
  const done = (id: string) =>
    setAnswering((was) => {
      const next = new Set(was);
      next.delete(id);
      return next;
    });
  const aboutOf = (some: typeof plans) =>
    some.map(({ a, r }) =>
      aboutAsk(
        a,
        (r.ok ? r.parts : []).map((p) => ({ part: p.part, value: (p.step.how === "draft" ? { kind: "yes" } : p.step.value) as Row })),
        { approve: r.ok && approves(r.parts), ...namesOf(a) },
      ),
    );
  // Every row that can go at once, sent now, in the order ticked, before any that waits.
  const now = plans.map(({ a, r }) => sendRowNow(str(a.id), r.ok ? r.parts : []));
  const fast = plans.filter((_, i) => now[i]);
  if (fast.length) {
    const taken = now.flatMap((x) => x?.taken ?? []);
    const about = aboutOf(fast);
    showToast({ text: toastText(about), taken, asks: fast.map(({ a }) => str(a.id)), reopen: null, ticks: true }, about);
  }
  const results = await Promise.all(
    plans.map(({ a, r }, i) => {
      const id = str(a.id);
      const at = now[i];
      const ends: Promise<{ ok: boolean; taken: Array<{ ask: string; part: string }> }> = at
        ? at.settle.then((s) => {
            // Not taken whole: what the hub did not take leaves the toast; what it took keeps its Undo.
            if (!s.ok) unsay(at.taken, s.taken);
            return s;
          })
        : sendRow(id, r.ok ? r.parts : []);
      return ends.finally(() => done(id));
    }),
  );
  // What waited for the hub: said now, joining the toast the rows sent at once put up.
  const slow = plans.filter((_, i) => !now[i] && results[i]!.taken.length > 0);
  if (slow.length) {
    const about = aboutOf(slow);
    showToast({ text: toastText(about), taken: slow.flatMap((p) => results[plans.indexOf(p)]!.taken), asks: slow.map(({ a }) => str(a.id)), reopen: null, ticks: true }, about);
  }
  // Not taken whole (never one the member's own Undo stopped): the first opens, held from a press a moment, as it comes
  // under the pointer; refused after the list moved on, a fault toast says why too.
  const at = plans.findIndex((_, i) => !results[i]!.ok && !(results[i] as Settled).undone);
  if (at < 0) return void (results[0]!.ok && push?.land());
  const id = str(plans[at]!.a.id);
  const why = (results[at] as Partial<Settled>).why;
  if (now[at] && why) sayFault({ text: why, taken: [], asks: [], reopen: null, ticks: false, tone: "fault", fault: faultKindOf(why) }, aboutOf([plans[at]!]));
  moved([`ask:${id}`]);
  openAsk(id);
}

export { answering };
