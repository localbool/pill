// The quiet actions on what was said in a thread: Copy on a message or a finished reply, and Fork from here, which
// starts a new thread holding the conversation up to that point (`thread.fork`) once the member confirms (unless they
// said never to ask again, on this device), and the line on a fork that names the thread it came from. Kept apart from
// Thread.tsx, which places them and mounts the one confirm.

import { Show, createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { send, useRow } from "../sync";
import { openThread } from "../route";
import { copyText } from "../clipboard";
import { toast } from "../kit";
import { Confirm } from "../kit/Sheet";
import { Ic, str } from "../ui";
import { forkRefusal } from "../shell/refusals";
import { forkConfirmLead, forkMade, forkedFromWords, setSkipForkConfirm, skipForkConfirm } from "./copyAndFork";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";
import "../i18n/catalogs/en/threadBoot";
import "../design/message-actions.css";

/** How long the check stays where Copy was. */
export const COPIED_MS = 1500;

/** Copy: the words on the clipboard, then a check in its place for a moment. */
export function CopyButton(props: { text: () => string; label: string; class?: string }): JSX.Element {
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => timer && clearTimeout(timer));
  const copy = async () => {
    const ok = await copyText(props.text());
    if (!ok) return void toast(t("thread.message.notCopied"));
    setCopied(true);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => setCopied(false), COPIED_MS);
  };
  return (
    <button type="button" class={props.class ? `ib ma-copy ${props.class}` : "ib ma-copy"} aria-label={copied() ? t("thread.message.copied") : props.label} title={copied() ? t("thread.message.copied") : t("thread.message.copy")} data-copied={copied() ? "" : undefined} onClick={() => void copy()}>
      <Ic i={copied() ? "i-check" : "i-copy"} class="ic s" />
    </button>
  );
}

/** Where a fork is made from: the thread, its place in the app, and the piece and version it is cut at. */
export interface ForkAt {
  thread: string;
  project: string | null;
  /** The last piece the fork keeps; left out, all of it. */
  upto?: number | null;
  version?: number | null;
}

/** One fork at a time across the app: a second press while one is asked does nothing. */
const [forking, setForking] = createSignal(false);
export { forking };

/** How a fork says what happened: `onError` takes a refusal's words instead of a toast; `onMade` runs once the fork
 * exists, just before it opens. */
export interface ForkOpts {
  onError?: (reason: string) => void;
  onMade?: () => void;
}

/** Forks the thread and opens the fork; says why in words when it can't. */
export async function forkThread(at: ForkAt, opts?: ForkOpts): Promise<boolean> {
  if (forking()) return false;
  const refuse = (msg: string) => (opts?.onError ? opts.onError(msg) : toast(msg));
  setForking(true);
  try {
    const args: Record<string, unknown> = { thread: at.thread };
    if (at.upto) args.upto = at.upto;
    if (at.version) args.version = at.version;
    const a = await send("thread.fork", args).answer;
    if (!a.ok) {
      refuse(forkRefusal((a as { reason?: unknown }).reason));
      return false;
    }
    const made = forkMade(a.output);
    if (!made) {
      refuse(t("thread.message.notForked"));
      return false;
    }
    opts?.onMade?.();
    openThread(made, at.project);
    return true;
  } catch {
    refuse(forkRefusal("no answer from the hub"));
    return false;
  } finally {
    setForking(false);
  }
}

// The confirm before a fork: one across the app (Thread.tsx mounts it once), what it would fork, its box and its words.
const [pendingFork, setPendingFork] = createSignal<ForkAt | null>(null, { ownedWrite: true });
const [skip, setSkip] = createSignal(false, { ownedWrite: true });
const [why, setWhy] = createSignal("", { ownedWrite: true });
export { pendingFork };

/** Every way to fork comes here: the confirm, its box clear, unless the member said never to show it again. */
export function requestFork(at: ForkAt): void {
  if (forking()) return;
  if (skipForkConfirm()) return void forkThread(at);
  setSkip(false);
  setWhy("");
  setPendingFork(at);
}

const closeFork = () => {
  setPendingFork(null);
  setSkip(false);
  setWhy("");
};

/**
 * "Fork thread?": Cancel, or Fork thread; "Never show this again" is kept only once the fork is made. Each thread's pane
 * mounts one, open only for a fork asked from that thread; a pane unmade with its confirm open (the member moved to
 * another thread: the pane is keyed by its thread) lets it go, so it never comes back open, nor keeps its box.
 */
export function ForkConfirm(props: { thread: string }): JSX.Element {
  const mine = () => pendingFork()?.thread === props.thread;
  let alive = true;
  onCleanup(() => {
    alive = false;
    if (!untrack(forking) && untrack(pendingFork)?.thread === props.thread) closeFork();
  });
  const confirm = async () => {
    const at = pendingFork();
    const remember = skip();
    if (!at || at.thread !== props.thread || forking()) return;
    setWhy("");
    // Closed as the fork is made, before it opens: the thread it opens on never mounts the confirm still open. A refusal
    // that comes back after the pane was unmade lets the confirm go and is said as a toast instead.
    const ok = await forkThread(at, {
      onError: (msg) => {
        if (alive) setWhy(msg);
        else {
          closeFork();
          toast(msg);
        }
      },
      onMade: () => setPendingFork(null),
    });
    if (!ok) return;
    if (remember) setSkipForkConfirm(true);
    closeFork();
  };
  return (
    <Confirm
      open={mine()}
      title={t("thread.message.forkTitle")}
      lead={forkConfirmLead(mine() ? pendingFork()?.upto : undefined)}
      ok={t("thread.message.fork")}
      safe={t("threadBoot.message.cancel")}
      danger={false}
      busy={forking()}
      why={why() || undefined}
      onCancel={() => !forking() && closeFork()}
      onOk={() => void confirm()}
    >
      <label class="ma-fork-skip">
        <input type="checkbox" checked={skip()} disabled={forking()} onChange={(e) => setSkip(e.currentTarget.checked)} />
        <span>{t("thread.message.neverAgain")}</span>
      </label>
    </Confirm>
  );
}

/** Fork from here: a new thread from the conversation up to this message or reply. */
export function ForkButton(props: { at: () => ForkAt; class?: string }): JSX.Element {
  return (
    <button
      type="button"
      class={props.class ? `ib ma-fork ${props.class}` : "ib ma-fork"}
      aria-label={t("thread.message.forkThreadHere")}
      title={t("thread.message.forkHere")}
      aria-disabled={forking() ? "true" : undefined}
      onClick={() => requestFork(props.at())}
    >
      <Ic i="i-fork" class="ic s" />
    </button>
  );
}

/** A finished reply's own row, under its words: Copy and Fork from here, quiet until the reply is hovered or focused. */
export function ReplyActions(props: { words: () => string; fork: ForkAt | null }): JSX.Element {
  return (
    <div class="ag-tl" role="group" aria-label={t("thread.message.replyActions")}>
      <Show when={props.words().length > 0}>
        <CopyButton text={props.words} label={t("thread.message.copyReply")} />
      </Show>
      <Show when={props.fork}>{(at) => <ForkButton at={at} />}</Show>
    </div>
  );
}

/** On a fork, the line that names the thread it came from; a press opens that thread. */
export function ForkedFrom(props: { parent: string }): JSX.Element {
  const parent = useRow("thread", () => props.parent);
  const title = () => str(parent()?.title) || t("thread.message.pastThread");
  // The line up to the title, which is a button of its own and stands last in every language.
  const lead = () => {
    const all = t("thread.message.forkedFrom", { title: title() });
    return all.slice(0, all.length - title().length);
  };
  return (
    <p class="sub th-fork">
      <Ic i="i-fork" class="ic s" />
      <Show when={parent() !== null} fallback={<span>{forkedFromWords(null)}</span>}>
        <span>{lead().trimEnd()}</span>
        {lead().endsWith(" ") ? " " : ""}
        <button type="button" class="lk th-fork-l" onClick={() => openThread(props.parent, str(parent()?.project) || null)}>
          {title()}
        </button>
      </Show>
    </p>
  );
}
