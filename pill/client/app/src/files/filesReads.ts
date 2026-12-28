// Files' three reads of a machine: its volumes, Go to file and recent files, over this device's line to the hub. Files and
// Go to file alone ask them, so they come with those screens, and what they say (`explorer.ts`) with them.

import { untrack } from "solid-js";
import { link, read, the } from "../sync";
import { FIND_LIMIT, RECENT_LIMIT, filesTrouble, homeOnly, isJumpQuery, latestOnly, olderMachineTrouble, typedJump } from "./explorer";
import type { FilesSurface, FilesTrouble, FindAnswer, ReadFailure, RecentAnswer, Volume, VolumesAnswer } from "./explorer";

/** A typed read of Files: its answer, or what went wrong in the app's words (`filesTrouble`), never the hub's text. */
export type FilesRead<T> = { ok: true; answer: T } | { ok: false; trouble: FilesTrouble };

/** What the Files reads ask the hub through: the named reads and the shipped folder and file reads. */
export interface FilesWire {
  read<T>(name: string, args: Record<string, unknown>): Promise<T>;
  files(ask: Record<string, unknown>): Promise<{ page: Record<string, unknown> | null; piece: Record<string, unknown> | null }>;
  /** Counts the hub's lines: a new line may reach a newer hub, so what was learned of the last one is learned again. */
  line(): number;
  /** A message for a client bug, never shown. */
  log?(message: string): void;
}

const said = (err: unknown) => String((err as Error)?.message ?? err ?? "");
const text = (v: unknown) => (typeof v === "string" ? v : "");

/** A folder or file read's failure fields, flattened beside `error` (`ReadFailure`): absent from an older node. */
export function readFailureOf(row: Record<string, unknown> | null | undefined): ReadFailure | null {
  if (!row || typeof row.status !== "string") return null;
  return {
    status: row.status,
    permission_kind: text(row.permission_kind) || null,
    permission_subject: text(row.permission_subject) || null,
    volume_id: text(row.volume_id) || null,
    hint: text(row.hint) || null,
  };
}

/**
 * The three reads of the Files contract (`files.volumes`, `files.find`, `files.recent`), typed, with the soft fallback:
 * a hub without them gives Home alone (a folder read of `~`), no "Recent", and Go to file a typed path only (a folder
 * read, then a file read). A machine from before them is learned once and not asked again on its line, until "Check
 * again" (`fresh`) asks. `machine` names the machine in the app's words. Each machine's last volumes list is kept, so
 * a read that names a drive that is gone only by its id can still name it.
 */
export function filesReads(wire: FilesWire) {
  /** The line on which the hub said it has no such reads; none while it may. */
  let olderHub: number | null = null;
  /** Each machine from before the reads, by the line it was learned on. */
  const olderMachine = new Map<string, number>();
  const kept = new Map<string, VolumesAnswer>();
  const finds = latestOnly();

  const older = (node: string) => olderHub === wire.line() || olderMachine.get(node) === wire.line();
  const refused = (err: unknown, node: string, machine: string, where: FilesSurface): FilesTrouble => {
    const reason = said(err);
    const trouble = filesTrouble(reason, machine, where);
    if (trouble.kind === "older_hub") olderHub = wire.line();
    if (trouble.kind === "older_machine") olderMachine.set(node, wire.line());
    if (trouble.log) wire.log?.(`files: ${reason}`);
    return trouble;
  };
  /** A fallback read's failure in the app's words; one answered with the failure line is logged. */
  const fallbackTrouble = (reason: string, machine: string, where: FilesSurface): FilesTrouble => {
    const trouble = filesTrouble(reason, machine, where);
    if (trouble.log) wire.log?.(`files: ${reason}`);
    return trouble;
  };

  /** Home alone, from a folder read of `~`: where the node resolves it. */
  async function homeFallback(node: string, machine: string): Promise<FilesRead<VolumesAnswer>> {
    try {
      const page = (await wire.files({ what: "folder", node, path: "~", limit: 1 })).page ?? {};
      if (text(page.error)) return { ok: false, trouble: fallbackTrouble(text(page.error), machine, "root") };
      return { ok: true, answer: homeOnly(node, text(page.path) || "~") };
    } catch (err) {
      return { ok: false, trouble: fallbackTrouble(said(err), machine, "root") };
    }
  }

  return {
    /** The locations of `node`: `fresh` looks again now ("Check again"), and asks a machine learned as older again too. */
    async volumes(node: string, machine: string, opts: { fresh?: boolean } = {}): Promise<FilesRead<VolumesAnswer> & { trouble?: FilesTrouble }> {
      if (older(node) && !(opts.fresh && olderHub !== wire.line())) {
        const home = await homeFallback(node, machine);
        // An older hub falls back without a word; an older machine says again that it needs an update.
        return home.ok && olderHub !== wire.line() ? { ...home, trouble: olderMachineTrouble(machine, "root") } : home;
      }
      try {
        const answer = await wire.read<VolumesAnswer>("files.volumes", { node, ...(opts.fresh ? { fresh: true } : {}) });
        olderMachine.delete(node);
        const typed: VolumesAnswer = { ...answer, volumes: (answer.volumes ?? []) as Volume[] };
        kept.set(node, typed);
        return { ok: true, answer: typed };
      } catch (err) {
        const trouble = refused(err, node, machine, "root");
        if (!trouble.fallback) return { ok: false, trouble };
        const home = await homeFallback(node, machine);
        // An older hub falls back without a word; an older machine says it needs an update beside its Home.
        return home.ok ? { ...home, ...(trouble.kind === "older_machine" ? { trouble } : {}) } : home;
      }
    },

    /** The last volumes list `node` answered, for naming a drive a read names by id alone. */
    kept(node: string): VolumesAnswer | undefined {
      return kept.get(node);
    },

    /**
     * Go to file: `files.find`, numbered, so only the latest request's answer comes back (an older one resolves to
     * `null`, to be dropped). On a hub or machine without it, a typed path only. An empty query warms the index.
     */
    async find(node: string, machine: string, ask: { query: string; volume?: string | null; hidden?: boolean; fresh?: boolean; home?: string }): Promise<FilesRead<FindAnswer> | null> {
      const n = finds.next();
      const query = ask.query.trim();
      const late = <T>(v: T): T | null => (finds.isLatest(n) ? v : null);
      const typed = async (): Promise<FilesRead<FindAnswer>> => {
        if (!isJumpQuery(query)) return { ok: true, answer: typedJump(query, ask.home ?? "", {}) };
        const path = query;
        let folder: Record<string, unknown> | null = null;
        let file: Record<string, unknown> | null = null;
        // A refusal of the read itself (not a node's answer that the path is not there) is logged when it gets the
        // failure line; this device or the machine being away is said as such, never "Nothing at that path".
        const away: { trouble: FilesTrouble | null } = { trouble: null };
        const refuse = (err: unknown) => {
          const trouble = fallbackTrouble(said(err), machine, "goto");
          if (trouble.kind === "offline") away.trouble = trouble;
          return { error: said(err) };
        };
        try {
          folder = (await wire.files({ what: "folder", node, path, limit: 1 })).page;
        } catch (err) {
          folder = refuse(err);
        }
        if (away.trouble) return { ok: false, trouble: away.trouble };
        if (!folder || text(folder.error)) {
          try {
            file = (await wire.files({ what: "file", node, path, offset: 0, length: 1 })).piece;
          } catch (err) {
            file = refuse(err);
          }
        }
        if (away.trouble) return { ok: false, trouble: away.trouble };
        const gone = text(file?.error) && !readFailureOf(file) && !readFailureOf(folder) ? filesTrouble(text(file?.error), machine, "goto") : null;
        if (gone && gone.kind === "offline") return { ok: false, trouble: gone };
        return {
          ok: true,
          answer: typedJump(query, ask.home ?? "", {
            folder: folder ? { path: text(folder.path), error: text(folder.error) || null, failure: readFailureOf(folder) } : null,
            file: file ? { path: text(file.path), size: Number(file.size) || 0, error: text(file.error) || null, failure: readFailureOf(file) } : null,
          }),
        };
      };
      // As with the volumes: Try again asks an older machine again, never a hub already known to lack the read.
      if (older(node) && !(ask.fresh && olderHub !== wire.line())) return late(await typed());
      try {
        const answer = await wire.read<FindAnswer>("files.find", {
          node,
          query,
          ...(ask.volume ? { volume: ask.volume } : {}),
          ...(ask.hidden ? { include_hidden: true } : {}),
          ...(ask.fresh ? { fresh: true } : {}),
          limit: FIND_LIMIT,
        });
        olderMachine.delete(node);
        return late({ ok: true, answer: { ...answer, hits: answer.hits ?? [], volumes_indexed: answer.volumes_indexed ?? [], path_jump: answer.path_jump ?? null } });
      } catch (err) {
        const trouble = refused(err, node, machine, "goto");
        if (!trouble.fallback) return late({ ok: false, trouble });
        return late(await typed());
      }
    },

    /** The root's "Recent" and Go to file's empty field. `null` where the hub or machine has none: "Recent" is left out. */
    async recent(node: string, machine: string): Promise<FilesRead<RecentAnswer> | null> {
      if (older(node)) return null;
      try {
        const answer = await wire.read<RecentAnswer>("files.recent", { node, scope: "all", limit: RECENT_LIMIT });
        return { ok: true, answer: { node: answer.node ?? node, threads: answer.threads ?? [], files: answer.files ?? [] } };
      } catch (err) {
        const trouble = refused(err, node, machine, "recent");
        return trouble.fallback ? null : { ok: false, trouble };
      }
    },
  };
}

/** The Files reads over this device's line to the hub. */
export const filesOnNode = filesReads({
  read: <T,>(name: string, args: Record<string, unknown>) => read<T>(name, args),
  files: (ask) => the().files(ask as never) as Promise<{ page: Record<string, unknown> | null; piece: Record<string, unknown> | null }>,
  line: () => untrack(link),
  log: (message) => console.warn(message),
});
