// Whether the page (or worker) this runs in is a secure context, as a browser's mixed-content check reads it. No
// imports, so the app's platform layer may read it by path.

/**
 * Whether plain `http://` / `ws://` to another machine would be refused here as mixed content: `isSecureContext` in a
 * browser, else (Node) whether the page was loaded over `https`. Never on a page loaded over `http`, nor in an app's
 * own scheme (`capacitor:` on iOS, `tauri:` on the desktop), whose web view the app's transport rules govern instead.
 * The Android app's page is `https://localhost`: the page says so itself (`MultiLineOptions.pageSecure`).
 */
export function pageIsSecure(): boolean {
  const g = globalThis as { isSecureContext?: boolean; location?: { protocol?: string } };
  const protocol = g.location?.protocol;
  if (protocol === "http:" || protocol === "capacitor:" || protocol === "tauri:") return false;
  if (typeof g.isSecureContext === "boolean") return g.isSecureContext;
  return protocol === "https:";
}
