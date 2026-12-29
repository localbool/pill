// What the drawing engine's worker answers. The worker hosts `@p10node/office-engine`'s prebuilt engine (0.23.1), which
// serves every method it has; the built-in editors use a few to draw (every write goes through `crates/office`), so the
// rest (collaboration, font fetching, raw package parts, PDF export…) are refused before they reach the engine. A
// refused call answers like any failed one: `{ id, ok: false, error }`.

/** The engine methods the built-in editors call. */
export const ALLOWED_ENGINE_METHODS: ReadonlySet<string> = new Set([
  "open",
  "save",
  "dirty",
  "docx.start",
  "docx.edit",
  "xlsx.load",
  "xlsx.block",
  "xlsx.cell",
  "xlsx.find",
  "xlsx.stats",
  "xlsx.listValues",
  "xlsx.refused",
  "xlsx.filterValues",
  "xlsx.fillTarget",
  "xlsx.set",
  "xlsx.format",
  "xlsx.undo",
  "xlsx.redo",
  "pptx.slide",
  "pptx.titles",
  "pptx.svg",
  "pptx.setText",
  "pptx.undo",
  "pptx.history",
]);

/** Never reachable, whatever else is allowed: collaboration, fonts fetched from elsewhere, raw parts, other exports. */
export const REFUSED_ENGINE_METHODS: readonly string[] = ["collab.xlsx.apply", "collab.xlsx.revert", "collab.xlsx.sequenced", "collab.pptx.apply", "collab.pptx.revert", "collab.digest", "fonts.set", "fonts.measure", "part", "plain.original", "mail.attachment", "pdf", "pages", "pdf.read", "xlsx.import", "docx.image", "pptx.image", "docx.link"];

export interface EngineRequest {
  id: number;
  method: string;
  args: unknown[];
}

/** Whether a message is a well-formed request for an allowed method; the reason when it is not. */
export function checkEngineRequest(data: unknown): { ok: true; req: EngineRequest } | { ok: false; id: number | null; error: string } {
  if (typeof data !== "object" || data === null) return { ok: false, id: null, error: "not a request" };
  const d = data as Record<string, unknown>;
  const id = typeof d.id === "number" && Number.isInteger(d.id) ? d.id : null;
  if (id === null) return { ok: false, id: null, error: "a request needs an integer id" };
  if (typeof d.method !== "string" || !ALLOWED_ENGINE_METHODS.has(d.method)) return { ok: false, id, error: `method ${JSON.stringify(d.method)} is not available` };
  if (!Array.isArray(d.args)) return { ok: false, id, error: "args is a list" };
  return { ok: true, req: { id, method: d.method, args: d.args } };
}

/** The bits of a worker's global scope the guard touches. */
export interface GuardScope {
  onmessage: ((event: { data: unknown }) => unknown) | null;
  postMessage(message: unknown): void;
}

/**
 * Wraps the engine's own `onmessage` (installed by importing the prebuilt worker) so only allowed requests reach it.
 * Returns false when there was no handler to wrap (the engine did not load).
 */
export function guardEngineScope(scope: GuardScope): boolean {
  const inner = scope.onmessage;
  if (typeof inner !== "function") return false;
  scope.onmessage = (event) => {
    const checked = checkEngineRequest(event.data);
    if (!checked.ok) {
      if (checked.id !== null) scope.postMessage({ id: checked.id, ok: false, error: checked.error });
      return;
    }
    return inner.call(scope, event);
  };
  return true;
}

/**
 * Starts the engine in a worker and guards it. The engine is loaded with a dynamic `import()`: its package does not
 * list the prebuilt worker among its side effects, so a static `import "…/worker"` is dropped by the bundler and the
 * worker would start empty. Requests that arrive while it loads wait and are replayed, in order, through the guard;
 * if it fails to load (or installs no handler) every request, waiting or later, is answered with an error.
 */
export function startGuardedEngine(scope: GuardScope, load: () => Promise<unknown>): Promise<boolean> {
  const early: { data: unknown }[] = [];
  const buffer = (event: { data: unknown }) => {
    early.push(event);
  };
  scope.onmessage = buffer;
  const failAll = () => {
    const refuse = (event: { data: unknown }) => {
      const id = (event.data as { id?: unknown } | null)?.id;
      if (typeof id === "number") scope.postMessage({ id, ok: false, error: "the Office engine did not start" });
    };
    scope.onmessage = refuse;
    for (const e of early.splice(0)) refuse(e);
    return false;
  };
  return load().then(
    () => {
      // The engine replaced our buffer with its own handler; anything else means it did not start.
      if (scope.onmessage === buffer || !guardEngineScope(scope)) return failAll();
      const handler = scope.onmessage!;
      for (const e of early.splice(0)) handler.call(scope, e);
      return true;
    },
    () => failAll(),
  );
}
