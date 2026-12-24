// What a page of Settings is called, by its area and its path there, as the page's own bar names it ("Claude Code",
// "pill-router"): Back reads it (`backLabel.ts`), Settings sets it as it loads (`nameSettingsPages`). A leaf that
// imports nothing of the app, so the call Settings makes while it loads can never meet a module that has not run yet
// (engineering/solid-2-ui-hazards/module-init-cycles).

type PageName = (area: string, path: string[]) => string;

let named: PageName | null = null;

/** Names Settings' pages by its areas' own titles: set by Settings as it loads. */
export function nameSettingsPages(name: PageName): void {
  named = name;
}

/** A page of Settings by the name its own bar draws; "" while Settings has not named it, or names it "Not found". */
export function settingsPageName(area: string, path: string[]): string {
  try {
    const t = named?.(area, path)?.trim() ?? "";
    return t === "Not found" ? "" : t;
  } catch {
    return "";
  }
}
