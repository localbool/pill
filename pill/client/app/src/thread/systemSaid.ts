// What the hub's own line in a thread says as it is drawn, in the app's language. Apart from `systemMessage.ts`, which the
// first screen reads (`pending.ts`): only an open thread draws one.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";
import type { Key } from "../i18n/types";

/**
 * What each summary says in the app's language: every one of the templates above, and those the hub writes of its own
 * (`runner/steer.rs`; `summary.rs` for a session's rotation). A summary is kept on its turn in English, whatever the app speaks.
 */
const SAYS = {
  "System message": "thread.sys.message",
  "System update": "thread.sys.update",
  "Sent by this thread": "thread.sys.selfSent",
  "Sent via a view": "thread.sys.viaView",
  "Routine ran": "thread.sys.routineRan",
  "Thread was resumed after restart": "thread.sys.resumed.restart",
  "Thread was resumed after rate limit": "thread.sys.resumed.limit",
  "Thread was resumed after sign-in refresh": "thread.sys.resumed.signIn",
  "Thread was resumed after provider error": "thread.sys.resumed.provider",
  "Thread was resumed after error": "thread.sys.resumed.error",
  "Quiet check-in sent": "thread.sys.quietCheckIn",
  "Hourly check-in": "thread.sys.hourly",
  "Thread registration reminder": "thread.sys.registration",
  "Board watch matched": "thread.sys.boardWatch",
  "Board wake received": "thread.sys.boardWake",
  "Scheduled follow-up": "thread.sys.followUp",
  "Scheduled wake fired": "thread.sys.wake",
  "Session rotation nudge": "thread.sys.rotation",
  "Project setup started": "thread.sys.projectSetup",
  "Project setup waiting": "thread.sys.projectSetupWaiting",
  "Wiki review started": "thread.sys.wiki.review",
  "Wiki change was not applied": "thread.sys.wiki.change",
  "Wiki move was not applied": "thread.sys.wiki.move",
  "Role change was not applied": "thread.sys.roleChange",
  "Routine change was not applied": "thread.sys.routineChange",
  "Routine failed repeatedly": "thread.sys.routineFailed",
  "Review notes sent": "thread.sys.deliverable.notes",
  "Deliverable was edited": "thread.sys.deliverable.edited",
  "Deliverable edit was accepted": "thread.sys.deliverable.accepted",
  "Hive check-in": "thread.sys.hive.checkIn",
  "Hive dispatch": "thread.sys.hive.dispatch",
  "Hive micro check-in": "thread.sys.hive.micro",
  "Pending check-in work": "thread.sys.hive.pending",
  "Task dispatched": "thread.sys.task.dispatched",
  "Task could not be dispatched": "thread.sys.task.notDispatched",
  "Task marked stuck": "thread.sys.task.stuck",
  "Task was woken": "thread.sys.task.woken",
  "Task lease lapsed": "thread.sys.task.lapsed",
  "Task closed": "thread.sys.task.closed",
  "Task sent back": "thread.sys.task.sentBack",
  "Task ready to claim": "thread.sys.task.ready",
  "Task handed to Hive": "thread.sys.task.toHive",
  "Report joined task": "thread.sys.task.report",
  "Wait resolved": "thread.sys.waitResolved",
  "Role capacity opened": "thread.sys.capacity",
  "Claim idle nudge": "thread.sys.claimIdle",
  "Stalled claim reclaimed": "thread.sys.claimStalled",
  "Question from thread": "thread.sys.question",
  "Message received on channel": "thread.sys.channel",
  "Notice posted": "thread.sys.notice",
  "New sender waiting": "thread.sys.newSender",
  "Helper finished": "thread.sys.helper",
  "Thread message was edited": "thread.sys.edited",
  "Ask waiting for review": "thread.sys.ask.waiting",
  "Ask was answered by rule": "thread.sys.ask.byRule",
  "Ask was answered by Hive": "thread.sys.ask.byHive",
  "Ask was answered": "thread.sys.ask.answered",
  "Ask answer was taken back": "thread.sys.ask.takenBack",
  "Ask answer was updated": "thread.sys.ask.answerUpdated",
  "Ask was withdrawn": "thread.sys.ask.withdrawn",
  "Ask was dismissed": "thread.sys.ask.dismissed",
  "Ask updated": "thread.sys.ask.updated",
  "Approved change failed": "thread.sys.approved.changeFailed",
  "Approved job failed to start": "thread.sys.approved.jobFailed",
  "Approved job started": "thread.sys.approved.jobStarted",
} as const satisfies Readonly<Record<string, Key>>;

/** A first thing and how many more came with it (`whatHappened`). */
const AND_MORE = /^(.+) and (\d+) more$/;

/** A summary as it is drawn, in the app's language: one the table knows, alone or with how many more; any other as it is. */
export function systemSaid(summary: string): string {
  const known = (said: string): string | null => (Object.hasOwn(SAYS, said) ? t(SAYS[said as keyof typeof SAYS]) : null);
  const more = AND_MORE.exec(summary);
  const first = more && known(more[1]!);
  return first ? t("thread.sys.andMore", { said: first, n: more[2]! }) : (known(summary) ?? summary);
}

/**
 * The heading of the hub's line (T5), as it is drawn: the line itself, or only "System message" where the line says no
 * more than that. `queued`: one that still waits for a later turn says so first ("Queued system message: ...").
 */
export function sysHeading(summary: string, queued = false): string {
  const kept = summary.trim();
  if (!kept || /^system (message|update)$/i.test(kept)) return queued ? t("thread.sys.queued") : t("thread.sys.message");
  const said = systemSaid(kept);
  return queued ? t("thread.sys.queuedSaid", { said }) : t("thread.sys.messageSaid", { said });
}
