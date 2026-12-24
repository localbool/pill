// Realistic fixtures for Inbox History (`#/inbox/history`): asks answered, withdrawn, declined and still open, notices
// still active and dismissed (one delivering a file), across a project, a second project and Home. Read by the shots
// that draw the page on the live app (test/inbox-history-shots.mjs, through test/ts.mjs) and seeded into its demo hub
// with the hub's own commands. Never imported by the app. Every name here is made up.

type Rec = Record<string, unknown>;

/** The threads the history comes from: `project` is the demo's first or second project, or none for Home. */
export const HISTORY_THREADS = {
  launch: { title: "Spring launch planning", project: 0 },
  vendors: { title: "Vendor contracts", project: 1 },
  errands: { title: "Errands", project: null },
} as const;

export type HistoryThread = keyof typeof HISTORY_THREADS;

export const HISTORY_CONTEXT = "The spring launch is on the 14th; the events team books the venue, the print run and the caterer this week.";

export interface HistoryAsk {
  thread: HistoryThread;
  title: string;
  blocking?: boolean;
  parts: Rec[];
  /** Answered: each part's answer, as `ask.answer` takes it. */
  answers?: Array<{ part: string; value: Rec; note?: string }>;
  /** Withdrawn, with why. */
  withdraw?: string;
}

const choice = (id: string, question: string, options: Array<[string, string, string]>): Rec => ({
  id,
  kind: "choice",
  question,
  options: options.map(([oid, label, consequence]) => ({ id: oid, label, consequence })),
});

/** Oldest first: each is raised, then answered or withdrawn, in this order. */
export const HISTORY_ASKS: HistoryAsk[] = [
  {
    thread: "launch",
    title: "Pick the launch venue",
    parts: [choice("venue", "Where do we hold the launch?", [["harbor", "Harbor Hall", "Holds 400, parking on site."], ["loft", "The Loft", "Holds 180, downtown."]])],
    answers: [{ part: "venue", value: { kind: "chosen", options: ["harbor"] }, note: "It holds everyone and has parking." }],
  },
  {
    thread: "launch",
    title: "Approve the poster print run",
    parts: [{ id: "print", kind: "approve", action: "Order 500 posters", does: "Sends the final proof to the printer.", where: "Print shop", undo: "Cancel within a day." }],
    answers: [{ part: "print", value: { kind: "yes" } }],
  },
  {
    thread: "launch",
    title: "Confirm the caterer headcount",
    parts: [{ id: "count", kind: "text", question: "How many guests should the caterer plan for?" }],
    withdraw: "The venue team owns the headcount now.",
  },
  {
    thread: "vendors",
    title: "Who signs the venue contract?",
    parts: [{ id: "who", kind: "text", question: "Name the person who signs for us." }],
    answers: [{ part: "who", value: { kind: "text", text: "Nadia Farouk" } }],
  },
  {
    thread: "vendors",
    title: "Approve the AV vendor deposit",
    parts: [{ id: "deposit", kind: "approve", action: "Pay the AV deposit", does: "Pays the vendor's 30% deposit.", where: "Vendor portal", undo: "Refundable for a week." }],
    answers: [{ part: "deposit", value: { kind: "no" }, note: "Wait for the second quote." }],
  },
  {
    thread: "errands",
    title: "Book the team dinner",
    parts: [choice("day", "Which night works?", [["fri", "Friday", "After the launch."], ["sat", "Saturday", "A quieter evening."]])],
    answers: [{ part: "day", value: { kind: "chosen", options: ["fri"] } }],
  },
  {
    thread: "errands",
    title: "Renew the domain for two years",
    parts: [{ id: "renew", kind: "approve", action: "Renew the domain", does: "Renews it for two more years.", where: "Registrar", undo: "Refund within five days." }],
  },
  {
    thread: "launch",
    title: "Name the launch event",
    blocking: true,
    parts: [{ id: "name", kind: "text", question: "What do we call the launch evening?" }],
  },
];

export interface HistoryNotice {
  thread: HistoryThread;
  key: string;
  text: string;
  dismiss?: boolean;
}

/** Oldest first. */
export const HISTORY_NOTICES: HistoryNotice[] = [
  { thread: "errands", key: "ih-dinner", text: "**Dinner** is booked for Friday at 8, table for six.", dismiss: true },
  { thread: "vendors", key: "ih-redlines", text: "Contract redlines are back from legal\n\nTwo clauses changed: payment terms and the cancellation window.", dismiss: true },
  { thread: "launch", key: "ih-proofs", text: "Poster proofs are in\n\nTwo layouts to compare before Friday; the print run waits on the pick.", dismiss: true },
  { thread: "launch", key: "ih-walkthrough", text: "## Venue walkthrough booked\n\nThursday at 10 with the events team at Harbor Hall." },
  { thread: "launch", key: "ih-build", text: "Nightly build is green\n\nAll 412 tests passed on main." },
];

/** The dismissed plain notice the sheet is drawn open on, by its first line. */
export const SHEET_NOTICE = "Poster proofs are in";
/** The answered ask opened on its own screen, Back to History. */
export const OPENED_ASK = "Pick the launch venue";
/** The search and filters drawn active. */
export const ACTIVE_SEARCH = { query: "venue", kind: "asks", status: "answered" } as const;
