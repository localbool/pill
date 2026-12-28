// Paths as every screen reads them: an address's folder, a path as the app writes it, and which are known to be files.
// The rest of what Files says of a path is `explorer.ts`. Pure.

/** Home, before the node has said where it is. */
export const HOME = "~";

/**
 * A path as the app writes it: a Windows node's canonical `\\?\C:\…` (and `\\?\UNC\server\…`) without its verbatim
 * prefix, so its crumbs, its folder and the names in it read as `C:\…`.
 */
export function plainPath(path: string): string {
  return path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
}

/** The folder a path is in; none at a root or at home before it is resolved. */
export function parentOf(path: string): string | null {
  path = plainPath(path);
  const p = path.length > 1 ? path.replace(/[\\/]+$/, "") : path;
  if (!p || p === "/" || p === HOME || /^[A-Za-z]:[\\/]?$/.test(p)) return null;
  const cut = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  if (cut < 0) return null;
  if (cut === 0) return "/";
  const up = p.slice(0, cut);
  if (/^[A-Za-z]:$/.test(up)) return `${up}\\`;
  return up;
}

/**
 * Paths known to be files, by machine: the address names a folder or a file alike (`#/files/<node>/<path>`), and a
 * path opened from a row or a Go to file hit is remembered as a file, so it opens in the reader with no folder read
 * first. A path not known is read as a folder, and one that answers that it is no folder is remembered then.
 */
const files = new Set<string>();
const fileKey = (node: string, path: string) => `${node}\n${plainPath(path)}`;
export function markFile(node: string, path: string): void {
  files.add(fileKey(node, path));
  // A long session keeps the newest few hundred.
  if (files.size > 400) files.delete(files.values().next().value as string);
}
export const isKnownFile = (node: string, path: string) => files.has(fileKey(node, path));
