// Realistic fixtures for interactive asks (slice 2): a `model` part, a `text` part that starts filled, a bundle of
// proposed settings (a rule, a role and a routine), and two whole new projects, one for accounting (handing its setup
// discussion what was learned) and one for engineering (asked from a sealed side). Read by the
// lab that draws the Layer 3 contact sheet (test/asks-interactive-shots.mjs) and by its render. Never imported by the
// app. Every name and id here is made up.

type Rec = Record<string, unknown>;

export const LAB_THREAD = "thr_01M9LAB0INTERACTIVE0000001";

/** The model catalogue the pickers offer: a row per model under each harness that runs it. */
export const LAB_MODELS = [
  { harness: "claude-code", harnessName: "Claude Code", model: "claude-opus-5-5", name: "Opus 5.5", efforts: ["low", "medium", "high", "xhigh"] },
  { harness: "claude-code", harnessName: "Claude Code", model: "claude-sonnet-5-5", name: "Sonnet 5.5", efforts: ["low", "medium", "high"] },
  { harness: "codex", harnessName: "Codex", model: "gpt-6.1-terra", name: "GPT-6.1 Terra", efforts: ["low", "medium", "high"] },
  { harness: "antigravity", harnessName: "Antigravity", model: "gemini-4-neon", name: "Gemini 4 Neon", efforts: ["low", "high"] },
];

const raised = { at: 1797400000000, by: { kind: "thread", thread: LAB_THREAD } };

export const MODEL_ASK: Rec = {
  id: "ask_01M9LAB0MODEL000000000001",
  title: "Pick a model for the release writer",
  state: "open",
  thread: LAB_THREAD,
  raised,
  brief: { context: "The writer drafts the weekly release notes from merged work. Long, careful drafts read best on a strong model." },
  parts: [
    {
      id: "writer",
      required: true,
      updated_rev: 1,
      spec: { kind: "model", question: "Which model should the writer run on?", suggested: { model: "claude-opus-5-5", harness: "claude-code", effort: "high" }, why: "Strongest at long, careful drafts", allow_clear: true },
    },
  ],
};

export const TEXT_ASK: Rec = {
  id: "ask_01M9LAB0TEXT0000000000001",
  title: "This week's release note",
  state: "open",
  thread: LAB_THREAD,
  raised,
  brief: { context: "Drafted from the four changes merged this week. Edit it as you like; what you send is published." },
  parts: [
    {
      id: "note",
      required: true,
      updated_rev: 1,
      spec: {
        kind: "text",
        question: "Publish this release note?",
        multiline: true,
        initial: "Faster sync on slow connections.\nAsk cards now let you edit what an agent proposes before you approve it.\nProject setup asks for everything in one place.",
        placeholder: "One line per change",
      },
    },
  ],
};

const change = (id: string, of: Rec, after: string, before = ""): Rec => ({ id, required: true, updated_rev: 1, spec: { kind: "change", of, before, after } });

export const BUNDLE_ASK: Rec = {
  id: "ask_01M9LAB0BUNDLE00000000001",
  title: "Set up the weekly review",
  state: "open",
  thread: LAB_THREAD,
  record_raised: true,
  together: true,
  raised,
  brief: { context: "A rule for how reviews go, a reviewer role to run them, and a routine that starts one every Friday." },
  parts: [
    change("rule", { kind: "setting", command: { name: "rule.add", args: { scope: { kind: "project", project: "prj_lab" }, text: "Every change gets one reviewer before it merges." } } }, "Every change gets one reviewer before it merges."),
    change(
      "role",
      { kind: "setting", command: { name: "role.create", args: { scope: { kind: "project", project: "prj_lab" }, name: "reviewer", text: "Reads each change before it merges and says what to fix.", model: "claude-opus-5-5", harness: "claude-code", effort: "xhigh", at_once: 2 } } },
      "Name: reviewer\nModel: claude-opus-5-5",
    ),
    change(
      "routine",
      { kind: "routine", routine: { name: "Friday review", scope: { kind: "workspace" }, does: { kind: "turn", text: "Review everything merged this week and post what needs follow-up.", model: "gemini-4-neon", harness: "antigravity" } } },
      "Friday review",
    ),
  ],
};

const team = (model: string, harness: string, effort: string, why: string, atOnce?: number): Rec => ({ model: { model, harness, effort }, why, ...(atOnce ? { at_once: atOnce } : {}) });

/** An accounting project: its icon, its team, and what its setup discussion is handed. */
export const SETUP_ACCOUNTING: Rec = {
  name: "Bookkeeping",
  icon: { kind: "glyph", glyph: "book" },
  hive: team("claude-opus-5-5", "claude-code", "high", "Plans the close and checks the numbers"),
  workhorse: team("claude-sonnet-5-5", "claude-code", "medium", "Files receipts and drafts invoices", 3),
  metadata: { covers: "Monthly close, receipts and invoices for the studio", goals: ["Close November by the 5th"] },
};

/** An engineering project, asked from a sealed side: its team, and nothing handed over. */
export const SETUP_ENGINEERING: Rec = {
  name: "Atlas Web",
  hive: team("gemini-4-neon", "antigravity", "high", "Coordinates reviews and releases"),
  workhorse: team("claude-opus-5-5", "claude-code", "high", "Builds and tests changes", 6),
};

const ENGINEERING_AFTER = [
  "Project: Atlas Web",
  "Hive: gemini-4-neon (antigravity, effort: high)",
  "Workhorse: claude-opus-5-5 (claude-code, effort: high)",
  "An open project, outside any sealed compartment: every open thread can read its name.",
].join("\n");

export function setupAsk(kind: "accounting" | "engineering"): Rec {
  const s = kind === "accounting" ? SETUP_ACCOUNTING : SETUP_ENGINEERING;
  return {
    id: kind === "accounting" ? "ask_01M9LAB0SETUPACCT00000001" : "ask_01M9LAB0SETUPENG000000001",
    title: kind === "accounting" ? "Create the Bookkeeping project" : "Create the Atlas Web project",
    state: "open",
    thread: LAB_THREAD,
    record_raised: true,
    raised,
    brief: {
      context:
        kind === "accounting"
          ? "You said you want help with the studio's monthly close. This makes a project for it, with its team."
          : "You asked for a project for the customer dashboard. This makes it, with its team.",
    },
    parts: [
      {
        id: "setup",
        required: true,
        updated_rev: 1,
        spec: { kind: "change", of: { kind: "project_setup", setup: s, ...(kind === "engineering" ? { sealed_origin: true } : {}) }, before: "", after: kind === "engineering" ? ENGINEERING_AFTER : `Project: ${String(s.name)}` },
      },
    ],
  };
}
