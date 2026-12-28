// The folders a project sends with its work (`settings.sent.folders`), read: what each is, whether any work reads it, and
// on which machine it is offered. Apart from the settings page that edits them (`projectPage.ts`), for the sidebar, which
// the first screen waits for. Pure, with no imports.

/**
 * One folder a project sends with its work (`settings.sent.folders`): its path and the machine
 * it is bound to, or none for any machine. On the wire a bare path when unbound, `{ path, node }` when bound.
 */
export type SentFolder = { path: string; node: string | null };

/** A folder entry as the wire holds it, read: a bare path, or `{ path, node }` (`node` absent or null: any machine). */
export function folderOf(raw: unknown): SentFolder | null {
  if (typeof raw === "string") return raw.trim() ? { path: raw, node: null } : null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as { path?: unknown; node?: unknown };
  if (typeof o.path !== "string" || !o.path.trim()) return null;
  return { path: o.path, node: typeof o.node === "string" && o.node ? o.node : null };
}

/** A list of folder entries read, any unreadable one left out. */
export const foldersOf = (raw: unknown): SentFolder[] => (Array.isArray(raw) ? raw.map(folderOf).filter((f): f is SentFolder => !!f) : []);

/** A project's folders sent with its work. */
export const projectFolders = (project: { settings?: unknown } | null | undefined): SentFolder[] =>
  foldersOf((((project?.settings ?? {}) as { sent?: { folders?: unknown } | null }).sent ?? {}).folders);

/** A path as compared, as `normal_path` in `crates/proto/src/node_files.rs` puts it: trimmed, `\` as `/`, `//`, `/./` and a trailing `/` gone (but `/` itself). */
export const pathKey = (p: string) => {
  const t = p.trim().replace(/\\/g, "/");
  const lead = t.startsWith("/") ? "/" : t.startsWith("~/") ? "~/" : "";
  const rest = t
    .slice(lead.length)
    .split("/")
    .filter((part) => part && part !== ".")
    .join("/");
  return rest || lead !== "~/" ? lead + rest : "~";
};

/** Whole folders no task may name, and the parts of a path that hold secrets: as `crates/proto/src/node_files.rs` has them. */
const BROAD = new Set(["/", "~", "~/library", "/users", "/home", "/root", "/etc", "/var", "/private", "/private/etc", "/private/var", "/system", "/library", "/usr", "/bin", "/sbin", "/opt", "/volumes", "/system/volumes", "/mnt", "/srv", "/applications"]);
const SECRET = [".ssh", ".gnupg", ".aws", ".kube", ".docker", ".config/gcloud", ".config/gh", ".config/glab-cli", ".local/share/pill", ".local/share/opencode/auth.json", ".codex/auth.json", ".claude/.credentials.json", ".gemini/oauth_creds.json", ".netrc", ".git-credentials", ".npmrc", "library/keychains", "library/application support/pill", "library/launchagents", "library/launchdaemons", ".git/hooks", ".config/systemd/user"];

/**
 * Whether a folder an older record holds is one no work reads now (a whole home or system folder, one that holds keys):
 * the hub leaves it out everywhere (`sent_folders_kept`) and lets it go with the next save, so its row says so.
 */
export function folderUnsupported(path: string): boolean {
  const p = pathKey(path).toLowerCase();
  if (!(p.startsWith("/") || p === "~" || p.startsWith("~/")) || p.split("/").includes("..")) return true;
  let parts = p.split("/").filter(Boolean);
  // A Mac's data volume by its other names (`/System/Volumes/Data/Users`, `/Volumes/<disk>/Users`).
  while (p.startsWith("/") && ((parts[0] === "system" && parts[1] === "volumes" && parts[2] === "data" && parts.length > 3) || (parts[0] === "volumes" && parts.length > 2))) parts = parts.slice(parts[0] === "system" ? 3 : 2);
  const on = p.startsWith("/") ? `/${parts.join("/")}` : p;
  if (BROAD.has(p) || BROAD.has(on)) return true;
  if (/^\/(users|home)\/[^/]+(\/library)?$/.test(on) || /^(\/private)?(\/var)?\/root\/library$/.test(on)) return true;
  if (/^(\/private)?\/etc\/(shadow|sudoers|master\.passwd)/.test(on)) return true;
  if (/^(~|\/(users|home)\/[^/]+|\/root)\/\.pill(\/|$)/.test(on)) return true;
  return SECRET.some((secret) => `/${parts.join("/")}/`.includes(`/${secret}/`));
}

/**
 * Whether a project's folder is offered on a machine's Files root: a bound folder only on its own machine; an unbound
 * one wherever the project runs (its target's machine), or on any machine when it names none.
 */
export function folderShownOn(f: SentFolder, target: string, node: string): boolean {
  if (f.node) return f.node === node;
  const on = /^(node|vm):(.+)$/.exec(target);
  return !on || on[2] === node;
}
