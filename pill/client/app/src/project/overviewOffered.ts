// Whether a project's Overview is the redesigned one (`feat:project_overview_v2`): its outcomes in priority order on the
// page itself, so the sidebar lists none. A leaf that knows no engine and needs no window: `features.ts` tells it whom to
// ask, so the router, the trail and the sidebar read it without the page.

const KEY = "pill.overview2";

/** What the hub said last, kept on the device (as `craft/which.ts` keeps capsules'): a project opened before the hub
 *  speaks is drawn by it, so one page never gives way to the other as it does. */
let last = false;
try {
  last = localStorage.getItem(KEY) === "on";
} catch {}
let said: () => boolean | null = () => null;

/** Told once by the app: whether the hub offers the page, or null while it has not said. */
export function overviewSaidBy(says: () => boolean | null): void {
  said = says;
}

/** Whether a project has the page. Read as it draws, so it follows the hub's next welcome. */
export const overviewOffered = (): boolean => said() ?? last;

/** The hub's word now, for `keepOverview`. */
export const overviewSaid = (): boolean | null => said();

/** Keeps the hub's word for the next time the app is opened; with none said yet, the last one stands. */
export function keepOverview(word: boolean | null): void {
  if (word === null || word === last) return;
  last = word;
  try {
    localStorage.setItem(KEY, word ? "on" : "off");
  } catch {}
}
