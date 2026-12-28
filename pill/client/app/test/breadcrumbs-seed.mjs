// What the breadcrumbs are for, seeded on a running demo hub (test/breadcrumbs-browser.test.mjs, test/breadcrumbs-shots.mjs):
// a helper of a helper, five deep; an ask the deepest raised, passed on by its Hive thread, that pins a workbook with two revisions; a discussion opened
// from that ask, which raised an ask of its own; an outcome with a task, and its part with one; a wiki doc at the top and one four folders down; a folder six down.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { cmd, rows, seedDeliverables } from "./deliverables-seed.mjs";

export const TITLES = ["Replace header Back with breadcrumbs", "Step 1: every surface", "Thread and run headers", "The title's press box", "Measure it on an iPad"];
export const LONG = "A discussion whose title somebody wrote as a whole sentence, long enough that no header it is ever drawn in has the room for all of it";

const one = (hub, kind, match, what) => {
  const row = rows(hub, kind).find(match);
  if (!row) throw new Error(`${what} was not made`);
  return row.id;
};

export function thread(hub, args, by) {
  cmd(hub, "thread.create", { harness: "claude-code", ...args }, by);
  return one(hub, "thread", (t) => t.title === args.title && (t.project ?? null) === (args.project ?? null), args.title);
}

/** Threads named `titles` in `project`, each the helper of the one before it. */
export function chain(hub, project, titles) {
  const ids = [];
  for (const title of titles) {
    const up = ids.at(-1);
    ids.push(thread(hub, { project, title, ...(up ? { parent: { thread: up, as: "helper" } } : {}) }, up));
  }
  return ids;
}

export function raise(hub, by, title) {
  cmd(hub, "ask.raise", { thread: by, title, context: "The next step waits on this choice.", parts: [{ id: "ok", kind: "approve", action: title, does: "Goes on with the next step.", where: "Pill", undo: "Say so before it ships." }] }, by);
  return one(hub, "ask", (a) => a.title === title, title);
}

/** The ask passed on to the member by the Hive thread it waits with, where it waits with one. */
export function passOn(hub, ask) {
  const hive = rows(hub, "ask").find((a) => a.id === ask)?.for_hive;
  if (hive) cmd(hub, "ask.escalate", { ask }, hive);
}

export function seedBreadcrumbs(hub) {
  const project = rows(hub, "project")[0].id;
  const threads = chain(hub, project, TITLES);
  const deep = threads.at(-1);
  const file = seedDeliverables(hub, { in: deep, proposal: false, askTitle: "Visual sign-off: the new headers", blocks: [{ kind: "quote", text: "Every screen above is a press away.", author: "The spec" }] });
  // A helper's ask is its Hive thread's first: the member sees it, its card in the helper's thread too, once passed on.
  passOn(hub, file.ask);
  const discussion = thread(hub, { project, title: "Go over the sign-off", ask: file.ask });
  const nested = raise(hub, discussion, "Ship the phone's taller header");
  cmd(hub, "outcome.create", { project, title: "Unified navigation" });
  const outcome = one(hub, "outcome", (o) => o.title === "Unified navigation", "the outcome");
  cmd(hub, "outcome.create", { project, parent: outcome, title: "Structured breadcrumbs" });
  const part = one(hub, "outcome", (o) => o.title === "Structured breadcrumbs", "its part");
  cmd(hub, "item.file", { project, outcome: part, title: "Switch every surface at once", closes_on: { kind: "manual" } });
  const task = one(hub, "item", (i) => i.title === "Switch every surface at once", "the task");
  cmd(hub, "item.file", { project, outcome, title: "Say where each screen stands", closes_on: { kind: "manual" } });
  const topTask = one(hub, "item", (i) => i.title === "Say where each screen stands", "the outcome's own task");
  const topDoc = "navigation-rules";
  cmd(hub, "wiki.write", { project, slug: topDoc, title: "Navigation rules", summary: "What leads where", body: "# Navigation rules\n\nEvery screen says what stands above it.\n", expected_version: 0, change_summary: "New doc" });
  const wiki = "architecture/client/navigation/headers/trail";
  cmd(hub, "wiki.write", { project, slug: wiki, title: "How a trail is worked out", summary: "The rules, in order", body: "# How a trail is worked out\n\nWhat it was opened under, then what its screen said, then its row, then its address.\n", expected_version: 0, change_summary: "New doc" });
  const folder = join(dirname(hub), "files", "Film", "Season 2", "Episode 4", "Edit", "Exports", "Reviews");
  mkdirSync(folder, { recursive: true });
  for (const name of ["cut-01.txt", "cut-02.txt", "notes.md"]) writeFileSync(join(folder, name), `# ${name}\n`);
  return { project, threads, deep, ...file, discussion, nested, outcome, part, task, topTask, topDoc, wiki, folder };
}
