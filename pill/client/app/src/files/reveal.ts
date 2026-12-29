// Show in Finder / Explorer / Files (Files Wave 3b): a file or folder shown, selected, in its machine's own file manager
// (`files.reveal`). Offered only where it works: a machine online that says `can_reveal` in `files.volumes` (one with a
// desktop; never a headless server or a cloud sandbox), for a path on it (never a file the hub keeps).
//
// Files polls its machine's volumes already and passes that answer in; a screen that does not (a thread's Side Panel)
// learns it with one read per machine, kept for the line to the hub.

import { createEffect, createSignal, untrack } from "solid-js";
import { link, read, useRow } from "../sync";
import { filesOnNode } from "./filesReads";
import { toast } from "../kit/Toast";
import { canReveal, nodeOnline, revealLabel, revealSaid, revealWhere } from "./explorer";
import type { VolumesAnswer } from "./explorer";
import { desktopFilesAvailable, isLocalAbsolutePath, revealLocalFile } from "./desktopNative";
import "../i18n/catalogs/en/files";
import "../i18n/catalogs/en/filesScreen";
import { t } from "../i18n/t";

/**
 * What each machine said of showing files, for a screen that does not poll its volumes: one read per machine on each
 * line to the hub. A new line (a reconnect, the hub or a machine updated) reads again, so a machine that gained or lost
 * `can_reveal` says so without a reload (Review 1 M3).
 */
const learned = new Map<string, Promise<VolumesAnswer | null>>();
let learnedOn: number | null = null;
function learn(node: string, machine: string, line: number): Promise<VolumesAnswer | null> {
  if (learnedOn !== line) {
    learned.clear();
    learnedOn = line;
  }
  let p = learned.get(node);
  if (!p) {
    const mine: Promise<VolumesAnswer | null> = filesOnNode.volumes(node, machine).then(
      (got) => (got.ok ? got.answer : null),
      () => null,
    );
    p = mine;
    learned.set(node, mine);
    // A read that failed (the machine away, an older hub) is asked again the next time, never kept as "no".
    void mine.then((a) => {
      if (!a && learned.get(node) === mine) learned.delete(node);
    });
  }
  return p;
}

export interface RevealOptions {
  /** The machine the files are on. */
  node: () => string | null | undefined;
  /** Its name, for the words said. */
  machine?: () => string;
  /** Its volumes as a screen that polls them has them (Files); left out, read once here. */
  answer?: () => VolumesAnswer | null | undefined;
  /** Whether it is online, as the screen knows it; left out, the hub's health says. */
  online?: () => boolean;
  /** The thread a path not absolute is in the folder of. */
  thread?: () => string | null | undefined;
  /**
   * Whether the machine is this computer, in the desktop app (`useThisComputer`): an absolute path is then shown by the
   * shell itself (`desktopNative.revealLocalFile`), with no round trip through the hub and its node. Left out, or on
   * any other machine, the hub's `files.reveal` as before.
   */
  local?: () => boolean;
}

/** What is said when the shell could not show a path on this computer, as `revealSaid` says the hub's refusals. */
export function localRevealSaid(label: string, why: string): string {
  const where = revealWhere(label);
  return why === t("filesScreen.native.tryAgain") ? t("files.reveal.tryAgain", { where }) : t("files.reveal.not", { why, where });
}

/** Show in Finder / Explorer / Files for one machine: whether a path can be shown, its words, and the action itself. */
export function useReveal(o: RevealOptions) {
  // The hub's health, watched only while a machine is named and the screen does not say itself whether it is online.
  const health = useRow("health", () => (!o.online && o.node() ? "workspace" : null));
  const [got, setGot] = createSignal<VolumesAnswer | null>(null, { ownedWrite: true });
  const online = () => {
    if (o.online) return o.online();
    const node = o.node();
    return !!node && nodeOnline({ id: node }, health()?.places as ReadonlyArray<Record<string, unknown>> | undefined);
  };
  if (!o.answer)
    createEffect(
      () => `${o.node() ?? ""}\u0000${online() ? 1 : 0}\u0000${link()}`,
      (k) => {
        const [node, on, line] = k.split("\u0000") as [string, string, string];
        if (!node) return void setGot(null);
        if (untrack(got)?.node !== node) setGot(null);
        if (on !== "1") return;
        void learn(node, untrack(() => o.machine?.() ?? ""), Number(line)).then((a) => {
          if (untrack(o.node) === node && untrack(link) === Number(line)) setGot(a);
        });
      },
    );
  const answer = () => (o.answer ? (o.answer() ?? null) : got());

  const busy = new Set<string>();
  const [revealing, setRevealing] = createSignal<ReadonlySet<string>>(new Set(), { ownedWrite: true });
  const mark = (key: string, on: boolean) => {
    if (on) busy.add(key);
    else busy.delete(key);
    setRevealing(new Set(busy));
  };

  const label = () => revealLabel(answer()?.os);
  return {
    /** "Show in Finder", "Show in Explorer" or "Show in Files", by the machine's system. */
    label,
    /** Whether `path` can be shown now. */
    can: (path: string | null | undefined) => canReveal({ node: o.node(), online: online(), can_reveal: answer()?.can_reveal, path }),
    /** Whether `path` is being shown now. */
    busy: (path: string) => revealing().has(`${o.node() ?? ""}\n${path}`),
    /** Shows `path` in the machine's file manager; what went wrong is said, never dropped. */
    async run(path: string): Promise<boolean> {
      const node = o.node();
      if (!node) return false;
      const key = `${node}\n${path}`;
      if (busy.has(key)) return false;
      const words = label();
      const machine = o.machine?.() ?? "";
      const thread = o.thread?.() ?? null;
      mark(key, true);
      // This computer, in the desktop app: the shell shows it itself.
      if (o.local?.() && isLocalAbsolutePath(path) && desktopFilesAvailable()) {
        try {
          const why = await revealLocalFile(path);
          if (why === null) toast(revealSaid(words, machine, null));
          else toast({ text: localRevealSaid(words, why), tone: "fault" });
          return why === null;
        } finally {
          mark(key, false);
        }
      }
      try {
        await read("files.reveal", { node, path, ...(thread ? { thread } : {}) });
        toast(revealSaid(words, machine, null));
        return true;
      } catch (err) {
        toast({ text: revealSaid(words, machine, String((err as Error)?.message ?? err)), tone: "fault" });
        return false;
      } finally {
        mark(key, false);
      }
    },
  };
}

export type Reveal = ReturnType<typeof useReveal>;
