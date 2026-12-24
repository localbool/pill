// The settings' tabs, in order, as the hub names them (`pill_proto::settings`): the System Settings' nine and a
// project's two, and the older names a caller may still open one by. No page here, so the unit tests read it.

/** The System Settings' tabs, in order (`pill_proto::settings::SYSTEM_TABS`). Nothing else is a tab of it. */
export const SYSTEM_TABS = ["System", "Memory", "Usage", "Harnesses", "Dictation", "Places", "Integrations", "Assistant", "Devices"] as const;
export type SystemTab = (typeof SYSTEM_TABS)[number];
/** A project's tabs (`PROJECT_TABS`). `Places` reads "Places for <project>". Roles are a page in the project's sidebar. */
export const PROJECT_TABS = ["Project", "Places"] as const;

/** Older names a caller may still open a tab by: Accounts is each harness's own page now. */
export const RENAMED: Readonly<Record<string, SystemTab>> = { Accounts: "Harnesses", Channels: "Assistant", Connections: "Integrations", Git: "Integrations", "Read aloud": "Dictation", Roles: "System", Rules: "System", Compartments: "System" };

/** The tab a name opens: its own, the one an older name moved to, else System. */
export const tabOf = (part: string): SystemTab => ((SYSTEM_TABS as readonly string[]).includes(part) ? (part as SystemTab) : (RENAMED[part] ?? "System"));
