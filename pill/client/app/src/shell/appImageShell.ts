// The AppImage's shell, followed and asked (`desktopAppImage.ts` reads what it says): its word is kept where the first
// screen can see it (`appImage.ts`). In a chunk of its own (`chunks.ts`), fetched as the app starts only where the shell
// has the bridge (`appImageHome.tsx`), so no other first screen carries any of it.

import { setAppImage } from "./appImage";
import { appImageApi, readAppImage } from "./desktopAppImage";
import type { AppImageApi, AppImageState } from "./desktopAppImage";

let shell: AppImageApi | null = null;
/** How many times the shell has said where it stands: an answer older than its last word is no news. */
let told = 0;

/** Follows the shell from here on, once per page. Null where it offers none. */
export function followAppImage(): AppImageApi | null {
  if (shell) return shell;
  shell = appImageApi();
  if (!shell) return null;
  shell.onState((s) => {
    told++;
    const said = readAppImage(s);
    if (said) setAppImage(said);
  });
  void askAppImage((a) => a.getState());
  return shell;
}

/** Asks the shell something: the state it answers with, or null when it refused. */
export async function askAppImage(ask: (a: AppImageApi) => Promise<AppImageState>): Promise<AppImageState | null> {
  if (!shell) return null;
  const at = told;
  try {
    const said = readAppImage(await ask(shell));
    if (said && at === told) setAppImage(said);
    return said;
  } catch {
    return null;
  }
}
