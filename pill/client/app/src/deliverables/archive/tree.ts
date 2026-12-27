// An archive's list as a tree, and as the rows drawn of it. Pure. Folders first, then the order a person reads names in
// (`page 2` before `page 10`); a run of folders with nothing else in them is one row (`src/main/java`).

import type { ArchiveEntry } from "./formats";
import { isMacNoise, nameOf, partsOf } from "./paths";

export interface TreeNode {
  id: string;
  /** Its name; of a run of folders, all of theirs. */
  name: string;
  path: string;
  /** A folder has none where the archive only names what is in it. */
  entry: ArchiveEntry | null;
  folder: boolean;
  noise: boolean;
  parent: TreeNode | null;
  children: TreeNode[];
}

export interface ArchiveTree {
  /** What stands at the top. */
  top: TreeNode[];
  byId: Map<string, TreeNode>;
  /** Its files (links too) in the tree's order. */
  files: TreeNode[];
  /** Its figures: files (a link is one, as the filter finds it) and folders as the archive has them (a run counts each), and what they open to. */
  counts: { files: number; folders: number; size: number };
  /** The macOS files left out (or, `noise`, shown). */
  hidden: number;
  /** Everything in it is a macOS file: shown, so it never reads as empty. */
  onlyNoise: boolean;
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const inOrder = (a: TreeNode, b: TreeNode): number =>
  Number(b.folder) - Number(a.folder) || names.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.entry?.id ?? 0) - (b.entry?.id ?? 0);

/** The most folders built: 10,000 names made for it, each 32 deep and none shared, come to 310,000 and stall the page. */
export const FOLDERS_MOST = 20_000;

/** The tree of `entries`; `noise`: with the files macOS leaves behind. */
export function treeOf(entries: readonly ArchiveEntry[], noise: boolean): ArchiveTree {
  const hidden = entries.reduce((n, e) => n + (e.kind !== "folder" && isMacNoise(e.path) ? 1 : 0), 0);
  const onlyNoise = entries.length > 0 && entries.every((e) => isMacNoise(e.path));
  const all = noise || onlyNoise;
  const byId = new Map<string, TreeNode>();
  const folders = new Map<string, TreeNode>();
  const root: TreeNode = { id: "", name: "", path: "", entry: null, folder: true, noise: false, parent: null, children: [] };
  const counts = { files: 0, folders: 0, size: 0 };
  const folderAt = (parts: readonly string[]): TreeNode => {
    let at = root;
    let path = "";
    for (const name of parts) {
      path = path ? `${path}/${name}` : name;
      let next = folders.get(path);
      if (!next) {
        // Past the most, what is deeper stands in the last folder there is; its own path still says where it lies.
        if (counts.folders >= FOLDERS_MOST) return at;
        next = { id: `d:${path}`, name, path, entry: null, folder: true, noise: isMacNoise(path), parent: at, children: [] };
        folders.set(path, next);
        at.children.push(next);
        counts.folders++;
      }
      at = next;
    }
    return at;
  };
  for (const e of entries) {
    const mac = isMacNoise(e.path);
    if (mac && !all) continue;
    const parts = partsOf(e.path);
    if (e.kind === "folder") {
      const folder = folderAt(parts);
      if (folder.path === parts.join("/")) folder.entry ??= e;
      continue;
    }
    const parent = folderAt(parts.slice(0, -1));
    parent.children.push({ id: `f:${e.id}`, name: parts.at(-1)!, path: e.path, entry: e, folder: false, noise: mac, parent, children: [] });
    counts.files++;
    counts.size += e.size;
  }
  const files: TreeNode[] = [];
  const settle = (node: TreeNode): void => {
    for (const [i, child] of node.children.entries()) {
      let c = child;
      // A folder whose one thing is a folder is drawn with it: the row stands for the last of the run.
      while (c.folder && c.children.length === 1 && c.children[0]!.folder) {
        const only = c.children[0]!;
        only.name = `${c.name}/${only.name}`;
        only.parent = node;
        c = only;
      }
      node.children[i] = c;
    }
    node.children.sort(inOrder);
    for (const c of node.children) {
      byId.set(c.id, c);
      if (c.folder) settle(c);
      else files.push(c);
    }
  };
  settle(root);
  for (const c of root.children) c.parent = null;
  return { top: root.children, byId, files, counts, hidden, onlyNoise };
}

/** Up to this many things, every folder starts open. */
export const OPEN_ALL_MOST = 40;

/** The folders open at first: all of a small archive's, else a lone one at the root. */
export function openAtFirst(tree: ArchiveTree): Set<string> {
  const lone = tree.top.length === 1 && tree.top[0]!.folder ? [tree.top[0]!.id] : [];
  return new Set(tree.byId.size <= OPEN_ALL_MOST ? [...tree.byId.values()].filter((n) => n.folder && (tree.onlyNoise || !n.noise)).map((n) => n.id) : lone);
}

/** The folders over a node, which are open for it to be seen. */
export function foldersOver(node: TreeNode | null | undefined): string[] {
  const out: string[] = [];
  for (let at = node?.parent ?? null; at; at = at.parent) out.push(at.id);
  return out;
}

/** A row drawn: a node, how deep it stands, and its place among its own (1-based) for a screen reader. */
export interface Row {
  id: string;
  node: TreeNode;
  depth: number;
  at: number;
  of: number;
}

/** The rows in view of a tree with `open` folders open, top to bottom. */
export function rowsOf(tree: ArchiveTree, open: ReadonlySet<string>): Row[] {
  const out: Row[] = [];
  const add = (nodes: readonly TreeNode[], depth: number): void => {
    for (const [i, node] of nodes.entries()) {
      out.push({ id: node.id, node, depth, at: i + 1, of: nodes.length });
      if (node.folder && open.has(node.id)) add(node.children, depth + 1);
    }
  };
  add(tree.top, 0);
  return out;
}

/** A filter's words, each to be found somewhere in a path. */
export const wordsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

/** The files whose path holds every word: those whose name holds them all first, then those whose name holds one. */
export function matchesOf(tree: ArchiveTree, words: readonly string[]): Row[] {
  const ranked: TreeNode[][] = [[], [], []];
  for (const node of tree.files) {
    const path = node.path.toLowerCase();
    if (!words.every((w) => path.includes(w))) continue;
    const name = nameOf(path);
    const held = words.filter((w) => name.includes(w)).length;
    ranked[held === words.length ? 0 : held > 0 ? 1 : 2]!.push(node);
  }
  const all = ranked.flat();
  return all.map((node, i) => ({ id: node.id, node, depth: 0, at: i + 1, of: all.length }));
}

/** `text` in runs, those a word of the filter matched marked. */
export function marksIn(text: string, words: readonly string[]): { text: string; on: boolean }[] {
  const low = text.toLowerCase();
  // A letter that grows as it is lowered (`İ`) would put every mark after it off its place: none then.
  if (!words.length || low.length !== text.length) return [{ text, on: false }];
  const on = new Uint8Array(text.length);
  for (const w of words) for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + w.length)) on.fill(1, i, i + w.length);
  const out: { text: string; on: boolean }[] = [];
  for (let i = 0; i < text.length; ) {
    let j = i + 1;
    while (j < text.length && on[j] === on[i]) j++;
    out.push({ text: text.slice(i, j), on: on[i] === 1 });
    i = j;
  }
  return out;
}
