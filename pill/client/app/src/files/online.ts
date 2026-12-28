// Whether a machine is online, alone: the sidebar asks it too, and the first screen waits for whatever that imports.

/** A node row's state as the hub's health says it: online, offline, or not known yet (drawn as online). */
export function nodeOnline(node: { id?: unknown; name?: unknown }, places: ReadonlyArray<Record<string, unknown>> | null | undefined): boolean {
  if (!places) return true;
  const h = places.find((x) => x && x.kind === "node" && (x.id && node.id ? x.id === node.id : x.name === node.name));
  return h ? h.up !== false : false;
}
