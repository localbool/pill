// The command line. Every answer is JSON on stdout; what went wrong is a line on stderr and the exit code.

import { spawn } from "node:child_process";
import { openSync, readFileSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Api } from "./api.js";
import { Client } from "./client.js";
import type { Obj } from "./codec.js";
import { NotPaired, Refused, Unreached, Usage, wordsOf } from "./errors.js";
import { jsonOf, serve } from "./mcp.js";
import { pair, platformId, readLink } from "./pair.js";
import { Store } from "./store.js";
import { watch } from "./watch.js";

const HELP = `pill-agent ${AGENT_VERSION}: connects this agent to a person's Pill workspace.

Connect
  pair <-|"<link>"> --name "<Agent>" --platform "<platform>" [--background] [--replace]
  whoami                              who this agent is, or how its link stands
  disconnect [--local]                give up access (--local: only forget it here)

Every day
  status                              projects, asks that wait, threads running
  projects | outcomes [<project>]
  threads [<project>] [--state running] [--limit n]
  read-thread <thr_...> [--limit n] [--before seq]
  send <thr_...|project> "<text>" [--file path]... [--title t]
  assistant ["<text>"] [--file path]...   message the member's assistant, or read it
  inbox [<project>]
  answer-ask <ask_...> <yes|no|option|words> [--part id] [--note text]
  wiki <project> [search <words> | read <slug> | write <slug> <text|-> --title --summary --change --version]
  board <project> [<channel>] [--limit n]
  deliverables [<project>] [--thread thr_...] [--limit n]
  download <del_...|att_...|path> [<to>] [--node nod_...] [--thread thr_...]
  upload <path>

Anything a paired device can do
  read <name> [json]                  a read of the hub
  cmd <name> [json]                   a command
  rows <collection> [json]            rows of the record
  get <what> [json]                   a get of the feed
  watch [--project p] [--thread t] [--only kinds] [--stdin]
  mcp                                 a local MCP server on stdio

A project is its name or id (to write to one, whole words of its name). "-" for a text, a link or json reads it from stdin; @path reads json from a file.
Exit codes: 1 the hub said no, 2 not understood, 3 not paired, 4 not reached.
`;

const SWITCHES = new Set(["background", "replace", "local", "stdin", "help", "version"]);
const VALUES = new Set(["name", "platform", "state", "limit", "before", "file", "title", "part", "note", "summary", "change", "version", "thread", "node", "project", "only"]);

interface Said {
  words: string[];
  flags: Record<string, string[]>;
}

/** `--version` alone is a switch, and with a value (`wiki ... write`) a page's version. */
export function readArgs(argv: string[]): Said {
  const words: string[] = [];
  const flags: Record<string, string[]> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      words.push(...argv.slice(i + 1));
      break;
    }
    const flag = /^--([a-z]+)(?:=([\s\S]*))?$/.exec(arg === "-h" ? "--help" : arg);
    if (!flag) {
      if (arg.startsWith("--") && !/\s/.test(arg)) throw new Usage(`There is no ${arg}. Run help. (Text that begins with -- goes after a lone --.)`);
      words.push(arg);
      continue;
    }
    const name = flag[1]!;
    let value = flag[2];
    if (value === undefined && VALUES.has(name) && (!SWITCHES.has(name) || words.length)) {
      value = argv[++i];
      if (value === undefined) throw new Usage(`--${name} needs a value.`);
    }
    if (!VALUES.has(name) && !SWITCHES.has(name)) throw new Usage(`There is no --${name}. Run help.`);
    (flags[name] ??= []).push(value ?? "");
  }
  return { words, flags };
}

async function fromStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function textOf(words: string[]): Promise<string> {
  return words.length === 1 && words[0] === "-" ? (await fromStdin()).replace(/\r?\n$/, "") : words.join(" ");
}

async function jsonArgs(words: string[]): Promise<Obj> {
  const said = words.join(" ").trim();
  if (!said) return {};
  let value: unknown;
  try {
    value = JSON.parse(said === "-" ? await fromStdin() : said.startsWith("@") ? readFileSync(said.slice(1), "utf8") : said);
  } catch (e) {
    throw new Usage(`The arguments are not JSON: ${wordsOf(e)}`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Usage("The arguments are one JSON object, such as '{\"limit\": 5}'.");
  return value as Obj;
}

/** Pairs in a process of its own, which goes on waiting after this one says so and ends. */
function pairBehind(store: Store, link: string, name: string, platform: string, replace: boolean): Promise<Obj> {
  const log = join(store.dir, "pair.log");
  rmSync(log, { force: true });
  const out = openSync(log, "ax", 0o600);
  // The link goes by its stdin: an argument can be read by anyone on the machine.
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "pair", "-", "--name", name, "--platform", platform, ...(replace ? ["--replace"] : [])], { detached: true, stdio: ["pipe", out, out] });
  child.stdin!.end(link);
  return new Promise((resolve, reject) => {
    let code: number | null = null;
    child.once("error", reject);
    child.once("exit", (c) => (code = c ?? 1));
    const look = setInterval(() => {
      const said = readFileSync(log, "utf8");
      if (code === null && !said.includes("Waiting for approval")) return;
      clearInterval(look);
      child.unref();
      if (code) reject(new Refused(said.trim().replace(/^pill-agent: /gm, "") || "Pairing ended early."));
      else resolve({ waiting: code === null, say: "Approve this agent in Pill: Settings -> External Agents.", next: "whoami", log });
    }, 100);
  });
}

/** What became of a link, from what the hub said of it (`pill/crates/hub/src/clients.rs`, `pair`). */
function endOf(e: unknown): "denied" | "expired" | "failed" {
  if (!(e instanceof Refused)) return "failed";
  return /\bdenied\b/.test(e.message) ? "denied" : /\bexpired\b|\bin time\b/.test(e.message) ? "expired" : "failed";
}

async function run(argv: string[], say: (text: string) => void): Promise<unknown> {
  const { words, flags } = readArgs(argv);
  const [command = "help", ...rest] = words;
  const flag = (name: string): string | undefined => flags[name]?.at(-1);
  const count = (name: string): number | undefined => {
    const said = flag(name);
    if (said === undefined) return undefined;
    if (!/^\d+$/.test(said)) throw new Usage(`--${name} is a number.`);
    return Number(said);
  };
  const need = (what: string, at = 0): string => {
    const word = rest[at];
    if (!word) throw new Usage(`${command} needs ${what}. Run help.`);
    return word;
  };
  const files = flags.file ?? [];
  if (flags.version && !words.length) return say(`${AGENT_VERSION}\n`);
  if (flags.help || command === "help") return say(HELP);

  const store = new Store();
  const client = new Client(store);
  const api = new Api(client);
  try {
    switch (command) {
      case "pair": {
        const said = need("the link from Settings -> External Agents");
        const link = await readLink(said === "-" ? await fromStdin() : said);
        const name = flag("name")?.trim() || `Agent on ${hostname()}`;
        const platform = platformId(flag("platform"));
        const kept = store.peek();
        if (kept && !flags.replace) throw new Usage(`This agent is paired already, as "${kept.name}". Run whoami; or pair with --replace to take a new link in its place.`);
        store.prepare();
        if (flags.background) return await pairBehind(store, said === "-" ? linkText(link) : said, name, platform, !!flags.replace);
        const about = { name, platform, pid: process.pid };
        let waited = false;
        try {
          const paired = await pair(link, {
            name,
            platform,
            onWaiting: (until) => {
              // Kept before it is said: whoever reads that may ask `whoami` next.
              waited = true;
              store.setPairing({ ...about, state: "waiting", until: until || Date.now() + 15 * 60 * 1000 });
              say(`Waiting for approval in Pill... Approve "${name}" in Settings -> External Agents${until ? ` before ${new Date(until).toISOString()}` : ""}.\n`);
            },
          });
          store.save(paired);
          return { paired: true, name, platform, device: paired.device, next: "status" };
        } catch (e) {
          // A hub not reached took no link: this one may still be good, and is not said to be over.
          if (waited || e instanceof Refused) store.setPairing({ ...about, state: endOf(e), until: 0, reason: wordsOf(e), ended_at: Date.now() });
          throw e;
        }
      }
      case "whoami":
        return await api.whoami();
      case "disconnect":
        if (!flags.local) return await api.disconnect();
        store.clear();
        return { forgotten: true, say: "Its access still stands until it is disconnected in Settings -> External Agents." };
      case "status":
        return await api.status();
      case "projects":
        return await api.projects();
      case "outcomes":
        return await api.outcomes(rest.join(" ") || undefined);
      case "threads":
        return await api.threads({ project: rest.join(" ") || undefined, state: flag("state"), limit: count("limit") });
      case "read-thread":
        return await api.readThread(need("a thread (thr_...)"), { limit: count("limit"), before: count("before") });
      case "send":
        return await api.send(need("a thread or project"), await textOf(rest.slice(1)), files, flag("title"));
      case "assistant":
        return rest.length || files.length ? await api.assistant(await textOf(rest), files) : await api.assistantFeed(count("limit") ?? 20);
      case "inbox":
        return await api.inbox(rest.join(" ") || undefined);
      case "answer-ask":
        return await api.answerAsk(need("an ask (ask_...)"), await textOf(rest.slice(1)), { part: flag("part"), note: flag("note") });
      case "wiki": {
        const project = need("a project");
        const what = rest[1] ?? "list";
        if (what === "list") return await api.wikiList(project);
        if (what === "search") return await api.wikiSearch(project, need("words", 2) && rest.slice(2).join(" "));
        if (what === "read") return await api.wikiRead(project, need("a page's slug", 2));
        if (what === "write") {
          const slug = need("a page's slug", 2);
          need("the page's text, or - to read it from stdin", 3);
          return await api.wikiWrite(project, slug, { body: await textOf(rest.slice(3)), title: flag("title"), summary: flag("summary"), change_summary: flag("change"), expected_version: count("version") });
        }
        throw new Usage("wiki <project> takes list, search, read or write.");
      }
      case "board":
        return await api.board(need("a project"), rest[1], count("limit"));
      case "deliverables":
        return await api.deliverables({ project: rest.join(" ") || undefined, thread: flag("thread"), limit: count("limit") });
      case "download":
        return await api.download(need("a deliverable (del_...), a file (att_...) or a path"), rest[1], { node: flag("node"), thread: flag("thread") });
      case "upload":
        return await api.upload(need("a file's path"));
      case "read":
        return await client.read(need("a read's name"), await jsonArgs(rest.slice(1)));
      case "cmd":
        return await client.command(need("a command's name"), await jsonArgs(rest.slice(1)));
      case "rows":
        return await client.rows(need("a collection"), await jsonArgs(rest.slice(1)));
      case "get":
        return await client.get(need("what to get"), await jsonArgs(rest.slice(1)));
      case "watch": {
        const project = flag("project");
        return await watch(client, { project: project ? await api.project(project) : undefined, thread: flag("thread"), only: flag("only")?.split(",").map((k) => k.trim()), input: flags.stdin ? process.stdin : undefined }, (line) => say(`${line}\n`));
      }
      case "mcp":
        store.paired();
        return await serve(api);
      default:
        throw new Usage(`There is no command ${command}. Run help.`);
    }
  } finally {
    client.close();
  }
}

/** A link read from stdin, put together again for the process that takes it over. */
function linkText(link: Awaited<ReturnType<typeof readLink>>): string {
  const at = link.mode === "relay" ? `${link.relayUrl}/pair/${link.hubId}` : `${link.hubUrl}/`;
  return `${at}#k=${link.hubKey}&t=${link.token}`;
}

const codeOf = (e: unknown): number => (e instanceof NotPaired ? 3 : e instanceof Unreached ? 4 : e instanceof Usage ? 2 : 1);

// The tunnel notes a failed dial on the console, for a browser's; what failed is said here once, as the error.
console.warn = () => {};

// Read by `head` or a reader that left: nothing more to say to it.
process.stdout.on("error", (e: NodeJS.ErrnoException) => process.exit(e.code === "EPIPE" ? 0 : 1));

run(process.argv.slice(2), (text) => void process.stdout.write(text)).then(
  (answer) => {
    if (answer !== undefined) process.stdout.write(`${jsonOf(answer, 2)}\n`);
  },
  (e: unknown) => {
    process.stderr.write(`pill-agent: ${wordsOf(e)}\n`);
    process.exitCode = codeOf(e);
  },
);
