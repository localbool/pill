// A model test (anomalyco/tear, `tear test`) of the channel setup wizard's model (`assistant/setup/setupModel.ts`:
// `openAt`, `next`, `stepsOf`, `phoneBack`, `phoneClose`, `leaveWord`, `pluginRemovable`, `checkCommand`,
// `saveCommand`) driven as `ChannelSetup.tsx` drives it, against the catalog the lab recorded from the plugins Pill
// ships (`fixtures/wizard-catalog.json`), with the hub's answers late, out of order, refused or lost on the line:
// checks answered after another was sent or after they were given up on, saves answered after the member moved on,
// pairings started, stopped and finished, and the member choosing, changing, cancelling and leaving all the while.
//
// The screen as `ChannelSetup.tsx` is: Connect sends `channel.check` tagged with the model's `check` (`check_sent`),
// its timer gives up (`check_lost`), its answer comes back `checked`; a save effect sends `channel.add` or
// `channel.update`, answered `saved` or `save_refused`; a pairing command's answer is `pairing`, `paired`,
// `pair_refused` or `pair_lost`. A line that drops under a read answers as a refusal in the engine's words.
//
// What it holds the model to:
//   - one-channel: the hub never holds an unfinished channel this wizard made that the wizard does not know of (made
//     twice, or made after the member moved on and lost), while the wizard is open.
//   - stale-dropped: an answer to a check other than the latest changes nothing.
//   - one-save: never two saves out at once.
//   - no-dead-end: Back on a phone always moves the wizard (or leaves it), unless a question is open or a save is
//     out; Close shows wherever Back is not the way out.
//   - keys-stay-keys: what was pasted into a key is sent only as a key (`secrets`), never in a setting, a channel's
//     name, a route or a command with no key in it.
//
// Planted bug (`--plant-bug`): `drops-check-number`, an answer taken for whichever check it answers (the model's
// `check` number left out of the screen's tag).
//
//   bash pill/scripts/tear-run.sh test pill/client/app/test/channel-setup.tear.ts --runs 200
//   bash pill/scripts/tear-run.sh test pill/client/app/test/channel-setup.tear.ts --plant-bug

import { readFileSync } from "node:fs";

import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";

import { loadMany } from "./ts.mjs";

const UI = { "../ui": 'const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));' };
const [, M] = (await loadMany(["assistant/setup/setupWords", "assistant/setup/setupModel"], UI)) as [unknown, typeof import("../src/assistant/setup/setupModel")];
const CATALOG = JSON.parse(readFileSync(new URL("./fixtures/wizard-catalog.json", import.meta.url), "utf8")).catalog;
const ENTRIES = M.entriesOf({ plugins: CATALOG });

type SetupState = import("../src/assistant/setup/setupModel").SetupState;
type SetupEvent = import("../src/assistant/setup/setupModel").SetupEvent;
type Effect = import("../src/assistant/setup/setupModel").Effect;
type Checked = import("../src/assistant/setup/setupWords").Checked;

const BUG = "drops-check-number";
/** What the member pasted into every key: never anywhere but a command's `secrets`. */
const SECRET = "S3CRET-pasted-key";
const LINE = "+15550100";
const SERVICES = ["iMessage", "Telegram", "WhatsApp"] as const;
/** Where a trial's wizard opens: `add`, `add-telegram`, `add-whatsapp`, `add-imessage`. */
const STARTS = [null, "telegram", "whatsapp", "imessage"] as const;

type How = "ok" | "ok_lines" | "invalid" | "dropped";
const answerOf = (how: How): Checked =>
  how === "ok"
    ? { ok: true, account_label: "Acme" }
    : how === "ok_lines"
      ? { ok: true, account_label: "Acme", lines: [{ address: LINE, kind: "phone", shared: false, status: "active" }] }
      : how === "invalid"
        ? { ok: false, error_kind: "invalid_credentials", reason: "The key was refused" }
        : // The line went under the read: the engine's words, not the hub's answer.
          { ok: false, reason: "the line dropped" };

interface Out<T> {
  id: number;
  tag: T;
}

interface Wizard {
  s: SetupState;
  /** Checks out, by the number the screen tagged them with. */
  checks: Out<number>[];
  /** Saves out: what they will make or change. */
  saves: Out<{ name: "channel.add" | "channel.update"; channel: string }>[];
  /** Pairing commands out (`pair_start`, `pair_finish`). */
  pairs: Out<"start" | "finish">[];
  next: number;
  /** The channels the hub holds that this wizard made, and every command and route the screen sent. */
  hub: Set<string>;
  /** The channels set up to the end (Done): kept on the hub, the wizard's no more ("Add another" starts afresh). */
  finished: Set<string>;
  made: number;
  sent: string[];
  bug: boolean;
}

type Act =
  | { op: "ui"; ev: SetupEvent }
  | { op: "phone-back" }
  | { op: "connect" }
  | { op: "check"; at: number; how: How }
  | { op: "check-timer"; at: number }
  | { op: "save"; at: number; ok: boolean }
  | { op: "pair"; at: number; how: "show" | "paired" | "waiting" | "expired" | "refused" | "lost" };

interface Reply {
  /** An answer to a check that is not the latest: the state before and after it. */
  stale?: { before: SetupState; after: SetupState };
  /** Phone Back: whether it moved anything. */
  back?: { moved: boolean; confirm: boolean; saving: boolean; left: boolean };
}

interface Snap {
  s: SetupState;
  checks: number[];
  saves: number;
  pairs: number;
  hub: string[];
  sent: string[];
  close: boolean;
  /** Phone Back here is the way out of the wizard. */
  backOut: boolean;
  steps: string[];
}

/** What the screen does with the model's effects (`ChannelSetup.tsx`'s `run`): commands to the hub, saves, leaving. */
function run(w: Wizard, effects: Effect[]) {
  for (const ef of effects) {
    if ("go" in ef) {
      w.sent.push(`go ${M.LINES_ADDRESS}`);
      continue;
    }
    if ("save" in ef) {
      const e = ENTRIES.find((x) => x.id === w.s.entry)!;
      const values: Record<string, string> = {};
      for (const f of e.auth) values[f.name] = SECRET;
      for (const f of e.settings) values[f.name] = f.name === e.line_setting ? LINE : "x";
      const cmd = M.saveCommand(w.s, e, values, [...w.hub].map((name) => ({ name, plugin: e.id })));
      w.sent.push(JSON.stringify({ name: cmd.name, args: { ...cmd.args, secrets: "(keys)" } }));
      w.saves.push({ id: w.next++, tag: { name: cmd.name, channel: String(cmd.args.name ?? cmd.args.channel ?? "") } });
      continue;
    }
    w.sent.push(JSON.stringify(ef));
    if (ef.send === "channel.remove") w.hub.delete(String(ef.args.channel));
    if (ef.send === "channel.pair_start") w.pairs.push({ id: w.next++, tag: "start" });
    if (ef.send === "channel.pair_finish") w.pairs.push({ id: w.next++, tag: "finish" });
  }
}

function dispatch(w: Wizard, ev: SetupEvent) {
  const step = M.next(w.s, ev, ENTRIES);
  w.s = step.state;
  if (w.s.open === "done" && w.s.channel) w.finished.add(w.s.channel);
  run(w, step.effects);
}

const openedAt = (seed: bigint): SetupState => {
  const service = STARTS[Number(seed % BigInt(STARTS.length))];
  return M.openAt(service ? { kind: "add", service } : { kind: "add" }, ENTRIES);
};

const wizardHost = host<Wizard, Act, Reply | null, Snap>({
  // Where the wizard opens, as an address may open it (step 1, a service's providers, or a service's keys): drawn
  // from the trial's seed, so a run spends its steps past step 1.
  open: (ctx) => ({ s: openedAt(ctx.seed), checks: [], saves: [], pairs: [], next: 0, hub: new Set<string>(), finished: new Set<string>(), made: 0, sent: [], bug: ctx.bug === BUG }),
  act(w, a) {
    switch (a.op) {
      case "ui":
        dispatch(w, a.ev);
        return null;
      case "phone-back": {
        const before = w.s;
        const sent = w.sent.length;
        const confirm = !!before.confirm;
        const saving = before.phase === "saving";
        dispatch(w, M.phoneBack(before));
        return { back: { moved: w.s !== before || w.sent.length > sent, confirm, saving, left: before.left } };
      }
      case "connect": {
        // Connect (`connect()`): the keys checked, the check tagged with the model's number.
        const e = ENTRIES.find((x) => x.id === w.s.entry);
        if (!e || w.s.open !== "connect" || w.s.phase !== "keys") return null;
        const values: Record<string, string> = {};
        for (const f of e.auth) values[f.name] = SECRET;
        const cmd = M.checkCommand(w.s, e, values);
        w.sent.push(JSON.stringify({ name: cmd.name, args: { ...cmd.args, secrets: "(keys)" } }));
        dispatch(w, { t: "check_sent" });
        w.checks.push({ id: w.next++, tag: w.s.check });
        return null;
      }
      case "check": {
        const c = w.checks.splice(a.at, 1)[0];
        if (!c) return null;
        const before = w.s;
        // The planted bug: the screen answers with the model's latest number, whichever check this answers.
        const n = w.bug ? w.s.check : c.tag;
        dispatch(w, { t: "checked", n, answer: answerOf(a.how), typed: null });
        return c.tag !== before.check ? { stale: { before, after: w.s } } : null;
      }
      case "check-timer": {
        const c = w.checks[a.at];
        if (c && w.s.phase === "asking" && w.s.check === c.tag) dispatch(w, { t: "check_lost", n: c.tag });
        return null;
      }
      case "save": {
        const sv = w.saves.splice(a.at, 1)[0];
        if (!sv) return null;
        if (!a.ok) {
          dispatch(w, { t: "save_refused" });
          return null;
        }
        // The hub made (or changed) the channel; the screen tells the model, which may have moved on.
        let channel = sv.tag.channel;
        if (sv.tag.name === "channel.add") {
          channel = `${channel || "Channel"} ${++w.made}`;
          w.hub.add(channel);
        }
        dispatch(w, { t: "saved", channel });
        return null;
      }
      case "pair": {
        const p = w.pairs.splice(a.at, 1)[0];
        if (!p) return null;
        if (a.how === "refused") dispatch(w, { t: "pair_refused" });
        else if (a.how === "lost") dispatch(w, { t: "pair_lost" });
        else if (p.tag === "start") {
          if (a.how === "show") dispatch(w, { t: "pairing", show: { kind: "code", value: "PILL-1234", code: "1234", to: LINE, expires_at: 0, ttl_ms: 600000 }, now: 0 });
          else dispatch(w, { t: "pair_refused" });
        } else if (a.how === "paired") dispatch(w, { t: "paired", answer: { channel: w.s.channel ?? "", paired: true, state: "paired", member_address: { kind: "phone", address: "+15550199" }, own_address: null, label: "You", reason: null } });
        else if (a.how === "expired") dispatch(w, { t: "paired", answer: { channel: w.s.channel ?? "", paired: false, state: "expired", member_address: null, own_address: null, label: null, reason: null } });
        else dispatch(w, { t: "paired", answer: { channel: w.s.channel ?? "", paired: false, state: "waiting", member_address: null, own_address: null, label: null, reason: null } });
        return null;
      }
    }
  },
  observe: (w) => ({
    s: w.s,
    checks: w.checks.map((c) => c.tag),
    saves: w.saves.length,
    pairs: w.pairs.length,
    hub: [...w.hub].filter((c) => !w.finished.has(c)).sort(),
    sent: [...w.sent],
    close: M.phoneClose(w.s),
    backOut: ["leave", "done"].includes(M.phoneBack(w.s).t),
    steps: M.stepsOf(w.s, ENTRIES).map((v) => `${v.id}:${v.state}${v.change ? "+change" : ""}`),
  }),
});

export default test<Act, undefined, { wizard: typeof wizardHost }>({
  id: "channel-setup",
  description: "The channel setup wizard never makes a channel twice or loses one, whatever order the hub answers in",
  maxSteps: 18,
  bug: BUG,
  hosts: { wizard: wizardHost },
  // Floors under what --runs 200 reaches on every seed (labels collected in `check`): a path that stops being reached
  // fails the run. Each is the lowest share across seeds 1..12, less 3 binomial SD at that share
  // (job_01MA6HVBJ1C14AWF3HF1SVGWBT); mean (min..max): at choose 78% (71.5..82.5), at connect 82.9% (78.5..88.5), at
  // hello 18.3% (14..20), channel made 18.3% (14..20). At done (1.9%, 0.5..3.5) is too rare to hold to a floor. tear
  // 0.4.0 matches a `cover` key against labels collected without a category, so a covered label is collected bare
  // (`w.collect(label)`) in `check`.
  cover: {
    "at choose": 61,
    "at connect": 69,
    "at hello": 6,
    "channel made": 6,
  },
  choices(w): Choice<Act>[] {
    const v = w.snapshots.wizard;
    const s = v.s;
    const ui = (ev: SetupEvent, weight = 1) => choice<Act>({ op: "ui", ev }, weight);
    const out: Choice<Act>[] = [choice<Act>({ op: "phone-back" }, 2), ui({ t: "leave" }), ui({ t: "cancel_setup" })];
    if (s.left) return [choice<Act>({ op: "phone-back" })];
    if (s.confirm) out.push(ui({ t: "confirm" }, 2), ui({ t: "keep" }, 2));
    if (s.open === "choose") {
      for (const name of SERVICES) out.push(ui({ t: "open_service", name }, 2));
      if (s.service) for (const e of ENTRIES.filter((x) => x.name === s.service)) out.push(ui({ t: "pick", entry: e.id }, 2));
      out.push(ui({ t: "other_channels" }));
    }
    if (s.open === "connect") {
      // A check given up on and still out, and Connect pressed again: the late answer races the new check's.
      out.push(choice<Act>({ op: "connect" }, v.checks.length && s.phase === "keys" ? 10 : 4), ui({ t: "typed" }), ui({ t: "save_without_checking" }), ui({ t: "keep_as_is" }));
      if (s.phase === "line") out.push(ui({ t: "pick_line", address: LINE }), ui({ t: "use_line" }, 3));
    }
    if (s.open === "hello") out.push(ui({ t: "skip" }), ui({ t: "new_show" }));
    if (s.open === "done") out.push(ui({ t: "done" }), ui({ t: "add_another" }));
    for (const step of ["choose", "connect", "hello"] as const) out.push(ui({ t: "change", step }));
    for (let at = 0; at < v.checks.length; at++) {
      for (const how of ["ok", "ok_lines", "invalid", "dropped"] as const) out.push(choice<Act>({ op: "check", at, how }, how === "ok" ? 3 : 1));
      out.push(choice<Act>({ op: "check-timer", at }, s.phase === "asking" ? 4 : 1));
    }
    for (let at = 0; at < v.saves; at++) out.push(choice<Act>({ op: "save", at, ok: true }, 4), choice<Act>({ op: "save", at, ok: false }, 1));
    for (let at = 0; at < v.pairs; at++) for (const how of ["show", "paired", "waiting", "expired", "refused", "lost"] as const) out.push(choice<Act>({ op: "pair", at, how }, how === "show" || how === "paired" ? 2 : 1));
    return out;
  },
  act(w, a) {
    w.hosts.wizard.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as Reply | null;
    if (r?.stale) expect(r.stale.after, "stale-dropped").toEqual(r.stale.before);
    if (r?.back && !r.back.confirm && !r.back.saving && !r.back.left) assert(r.back.moved, "no-dead-end", "Back on a phone did nothing");
  },
  check(w) {
    const v = w.snapshots.wizard;
    const s = v.s;
    if (!s.left) {
      const unknown = v.hub.filter((c) => c !== s.channel);
      assert(unknown.length === 0, "one-channel", `the hub holds ${JSON.stringify(v.hub)}; the wizard knows ${JSON.stringify(s.channel)}`);
    }
    assert(v.saves <= 1, "one-save", `${v.saves} saves out`);
    // Close is left out only where Back itself is the way out.
    if (!s.left) assert(v.close || v.backOut, "no-dead-end:close", `no Close and Back stays in, at ${s.open}`);
    assert(
      v.sent.every((c) => !c.includes(SECRET)) && !(s.channel ?? "").includes(SECRET),
      "keys-stay-keys",
      "a pasted key went out somewhere but a command's keys",
    );
    w.collect(`at ${s.open}`);
    w.collect(v.hub.length ? "channel made" : "no channel");
  },
});
