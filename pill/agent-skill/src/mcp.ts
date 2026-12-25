// A local MCP server on stdio (one JSON-RPC message a line): the same workspace for any agent that speaks MCP, over
// this agent's own line to the hub, so through pill.link it stays end to end encrypted.

import SKILL from "../SKILL.md";
import type { Api } from "./api.js";
import type { Obj } from "./codec.js";
import { wordsOf } from "./errors.js";
import { linesOf } from "./lines.js";

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SKILL_URI = "pill://skill/SKILL.md";
const INSTRUCTIONS =
  "Pill is the member's workspace of AI agents: projects, each with a Hive that runs its work, threads, outcomes, a wiki and an Inbox of asks that wait on the member. You act as that member. Start with pill_workspace_overview; hand work over with pill_thread_send to a project or thread. Answer an ask (pill_ask_answer) only as the member told you to. pill_read, pill_command and pill_collections do anything else a paired device can.";

interface Tool {
  name: string;
  description: string;
  args: Obj;
  required?: string[];
  writes?: true;
  run: (api: Api, a: any) => Promise<unknown>;
}

const str = (description: string): Obj => ({ type: "string", description });
const int = (description: string): Obj => ({ type: "integer", description });
const strs = (description: string): Obj => ({ type: "array", items: { type: "string" }, description });
const obj = (description: string): Obj => ({ type: "object", description, additionalProperties: true });
const PROJECT = str("A project's name or its id (prj_...)");
const FILES = strs("Paths of files on this machine to send with it");

export const TOOLS: readonly Tool[] = [
  { name: "pill_workspace_overview", description: "How the workspace stands: its projects, the asks that wait on the member, and the threads running now.", args: {}, run: (api) => api.status() },
  { name: "pill_projects_list", description: "Every project: its id, name, description and state.", args: {}, run: (api) => api.projects() },
  { name: "pill_outcomes_list", description: "The outcomes a project works towards, each with where it stands.", args: { project: PROJECT }, run: (api, a) => api.outcomes(a.project) },
  { name: "pill_threads_list", description: "Threads, latest first: title, state and last line.", args: { project: PROJECT, state: str("Only those in this state, such as running"), limit: int("At most this many (20)") }, run: (api, a) => api.threads(a) },
  { name: "pill_thread_read", description: "What was said in a thread, oldest first, and whether it is still running.", args: { thread: str("thr_..."), limit: int("How many pieces back (200)"), before: int("Older than this seq, to read on") }, required: ["thread"], run: (api, a) => api.readThread(a.thread, a) },
  { name: "pill_thread_send", description: "Send a message, with files if any, to a thread; or to a project by its whole name, which starts a new discussion with its Hive.", args: { to: str("thr_..., or a project's name or id"), text: str("The message"), files: FILES }, required: ["to", "text"], writes: true, run: (api, a) => api.send(a.to, a.text, a.files) },
  { name: "pill_thread_create", description: "Start a new discussion in a project with its first message: how to hand over a new task.", args: { project: PROJECT, text: str("What is wanted"), title: str("A short title"), files: FILES }, required: ["project", "text"], writes: true, run: async (api, a) => api.send((await api.projectFor(a.project)).id, a.text, a.files, a.title) },
  { name: "pill_assistant_send", description: "Message the member's own assistant in Pill.", args: { text: str("The message"), files: FILES }, required: ["text"], writes: true, run: (api, a) => api.assistant(a.text, a.files) },
  { name: "pill_assistant_read", description: "The member's conversation with their assistant in Pill, oldest first.", args: { limit: int("The newest this many") }, run: (api, a) => api.assistantFeed(a.limit) },
  { name: "pill_inbox_list", description: "What waits on the member: open asks with their parts and options, and notices.", args: { project: PROJECT }, run: (api, a) => api.inbox(a.project) },
  { name: "pill_ask_answer", description: "Answer an ask in the member's name, only as they told you to: yes, no, an option's id or label, or words.", args: { ask: str("ask_..."), answer: str("yes, no, an option, or words"), part: str("Which part, when it has several"), note: str("Words to go with the answer") }, required: ["ask", "answer"], writes: true, run: (api, a) => api.answerAsk(a.ask, a.answer, a) },
  { name: "pill_wiki_list", description: "The pages of a project's wiki.", args: { project: PROJECT }, required: ["project"], run: (api, a) => api.wikiList(a.project) },
  { name: "pill_wiki_search", description: "Search a project's wiki.", args: { project: PROJECT, query: str("Words to find") }, required: ["project", "query"], run: (api, a) => api.wikiSearch(a.project, a.query) },
  { name: "pill_wiki_read", description: "Read a page of a project's wiki.", args: { project: PROJECT, slug: str("The page's slug") }, required: ["project", "slug"], run: (api, a) => api.wikiRead(a.project, a.slug) },
  {
    name: "pill_wiki_write",
    description: "Write a page of a project's wiki, whole. A page that is there needs the version you read and a change summary.",
    args: { project: PROJECT, slug: str("The page's slug"), body: str("The whole page, in Markdown"), title: str("For a new page"), summary: str("One line"), change_summary: str("What changed"), expected_version: int("The version you read") },
    required: ["project", "slug", "body"],
    writes: true,
    run: (api, { project, slug, ...page }) => api.wikiWrite(project, slug, page),
  },
  { name: "pill_board_read", description: "The board a project's agents work on: its channels, or one channel's threads. Only agents of the project post there; to steer, message a thread.", args: { project: PROJECT, channel: str("A channel's path"), limit: int("At most this many") }, required: ["project"], run: (api, a) => api.board(a.project, a.channel, a.limit) },
  { name: "pill_deliverables_list", description: "Finished files the agents made, newest first.", args: { project: PROJECT, thread: str("thr_..."), limit: int("At most this many (50)") }, run: (api, a) => api.deliverables(a) },
  { name: "pill_file_download", description: "Save a deliverable (del_...), a kept file (att_...) or a machine's file (its path) on this machine, to send on.", args: { id: str("del_..., att_... or a path"), to: str("A folder or file name here"), node: str("For a path: the machine, nod_..."), thread: str("For a path: the thread that names it") }, required: ["id"], writes: true, run: (api, a) => api.download(a.id, a.to, { node: a.node, thread: a.thread }) },
  { name: "pill_file_upload", description: "Upload a file from this machine; the att_... id it gives is what messages and commands carry it by.", args: { path: str("The file's path here") }, required: ["path"], writes: true, run: (api, a) => api.upload(a.path) },
  { name: "pill_read", description: "Any of the hub's reads by its name (recall.ask, threads.search, usage.dashboard, wiki.history...), as a paired device asks them.", args: { name: str("The read's name"), args: obj("Its arguments") }, required: ["name"], run: (api, a) => api.client.read(a.name, a.args ?? {}) },
  { name: "pill_command", description: "Any of the hub's commands by its name (project.create, routine.create, outcome.close, thread.interrupt...), as a paired device sends them.", args: { name: str("The command's name"), args: obj("Its arguments") }, required: ["name"], writes: true, run: (api, a) => api.client.command(a.name, a.args ?? {}) },
  { name: "pill_collections", description: "The rows of any collection of the record (projects, items, roles, routines, contacts, nodes, jobs...).", args: { collection: str("The collection's name"), args: obj("project, id, state, limit, cursor, fields or view") }, required: ["collection"], run: (api, a) => api.client.rows(a.collection, a.args ?? {}) },
  { name: "pill_get", description: "Any of the feed's gets by its `what` (settings, folder, file, page, changes, threads_page, usage_dashboard...): the frame that answers it.", args: { what: str("What is asked for"), args: obj("Its fields") }, required: ["what"], run: (api, a) => api.client.get(a.what, a.args ?? {}) },
];

const failure = (code: number, message: string) => ({ error: { code, message } });

/** Bytes in an answer said as base64: JSON has no other way to hold them. */
export const jsonOf = (value: unknown, space?: number): string => JSON.stringify(value ?? null, (_k, v) => (v?.type === "Buffer" && Array.isArray(v.data) ? { base64: Buffer.from(v.data).toString("base64") } : v), space);

async function answer(api: Api, method: string, params: Obj): Promise<Obj> {
  switch (method) {
    case "initialize":
      return {
        result: {
          protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "pill", title: "Pill", version: AGENT_VERSION },
          instructions: INSTRUCTIONS,
        },
      };
    case "ping":
      return { result: {} };
    case "tools/list":
      return {
        result: {
          tools: TOOLS.map(({ name, description, args, required, writes }) => ({
            name,
            description,
            inputSchema: { type: "object", properties: args, ...(required ? { required } : {}) },
            annotations: { readOnlyHint: !writes },
          })),
        },
      };
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return failure(-32602, `There is no tool ${params.name}`);
      const args: Obj = params.arguments ?? {};
      const missing = (tool.required ?? []).filter((name) => args[name] === undefined);
      if (missing.length) return failure(-32602, `${tool.name} needs ${missing.join(", ")}`);
      try {
        return { result: { content: [{ type: "text", text: jsonOf(await tool.run(api, args)) }] } };
      } catch (e) {
        return { result: { isError: true, content: [{ type: "text", text: wordsOf(e) }] } };
      }
    }
    case "resources/list":
      return { result: { resources: [{ uri: SKILL_URI, name: "Pill skill", mimeType: "text/markdown" }] } };
    case "resources/templates/list":
      return { result: { resourceTemplates: [] } };
    case "resources/read":
      if (params.uri !== SKILL_URI) return failure(-32002, `There is no resource ${params.uri}`);
      return { result: { contents: [{ uri: SKILL_URI, mimeType: "text/markdown", text: SKILL }] } };
    default:
      return failure(-32601, `${method} is not a method here`);
  }
}

/** One message's response, or null for one that wants none (a notification, a response). */
async function respond(api: Api, message: unknown): Promise<Obj | null> {
  const m = message as Obj | null;
  if (typeof m !== "object" || m === null || Array.isArray(m) || m.jsonrpc !== "2.0") return { jsonrpc: "2.0", id: null, ...failure(-32600, "not a JSON-RPC 2.0 request") };
  if (typeof m.method !== "string" || m.id === undefined || m.id === null) return null;
  return { jsonrpc: "2.0", id: m.id, ...(await answer(api, m.method, m.params ?? {})) };
}

/** Serves until its input ends and what was asked by then is answered. */
export async function serve(api: Api, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<void> {
  const say = (message: unknown) => output.write(`${JSON.stringify(message)}\n`);
  const going = new Set<Promise<void>>();
  for await (const line of linesOf(input)) {
    if (!line.trim()) continue;
    const one = (async () => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        say({ jsonrpc: "2.0", id: null, ...failure(-32700, "not JSON") });
        return;
      }
      if (Array.isArray(message) && message.length) {
        const all = (await Promise.all(message.map((m) => respond(api, m)))).filter((r) => r !== null);
        if (all.length) say(all);
      } else {
        const response = await respond(api, message);
        if (response) say(response);
      }
    })();
    going.add(one);
    void one.finally(() => going.delete(one));
  }
  await Promise.all(going);
}
