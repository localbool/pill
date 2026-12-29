// The world the ask and notice pictures are taken in (asks-notices-shots.mjs): one project, "Atlas Store", whose agents
// ask and deliver the way agents do, against a real hub. One ask that weighs several questions with files to judge, one of
// each specialized kind, asks already decided and dismissed, and notices that deliver files or only words. Everything goes
// through the hub's own program, as a thread's seat or the member's. Every name, amount and address here is made up.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askOf, madeId } from "./asks-interactive-world.mjs";
import { cmd, registerKept, rows, uploadKept } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sha = (b) => createHash("sha256").update(b).digest("hex");

// ------------------------------------------------------------------------------------------------ the store's own pictures
// What the agents deliver: pages of the made-up store, drawn by the same headless Chrome and kept as PNGs.
const page = (w, h, body, css = "") => `<!doctype html><meta charset=utf-8><style>*{box-sizing:border-box;margin:0}body{width:${w}px;height:${h}px;font:15px/22px system-ui,Inter,Helvetica,Arial,sans-serif;color:#1d2320;background:#f4f2ec;overflow:hidden}${css}</style>${body}`;
const CHECK_CSS = `
.top{height:64px;background:#fff;display:flex;align-items:center;justify-content:space-between;padding:0 48px;font-weight:650;letter-spacing:-.01em;font-size:18px}
.top small{font-weight:500;color:#68716c;font-size:13px}
.w{display:grid;grid-template-columns:1fr 380px;gap:32px;padding:36px 48px}
h1{font-size:26px;line-height:32px;letter-spacing:-.02em;margin-bottom:18px}
.c{background:#fff;border-radius:16px;padding:22px 24px;margin-bottom:16px}
.c h2{font-size:15px;margin-bottom:12px}
.f{height:44px;border-radius:10px;background:#f1efe8;display:flex;align-items:center;padding:0 14px;color:#7a827d;margin-bottom:10px}
.r{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.b{height:48px;border-radius:12px;background:#1f5d45;color:#fff;font-weight:600;display:grid;place-items:center}
.k{background:#111;margin-bottom:14px}
.l{display:flex;justify-content:space-between;padding:7px 0;color:#4a534e}.l b{color:#1d2320}
.i{display:flex;gap:14px;align-items:center;margin-bottom:14px}.p{width:56px;height:56px;border-radius:12px}
.st{display:flex;gap:8px;margin-bottom:22px;color:#68716c;font-size:13px}.st span{padding:5px 12px;border-radius:99px;background:#e9e6dc}.st .on{background:#1f5d45;color:#fff}
.or{display:flex;align-items:center;gap:12px;color:#7a827d;font-size:13px;margin-bottom:14px}.or:before,.or:after{content:"";height:1px;flex:1;background:#e4e1d7}`;
const SUMMARY = `<div class=c><h2>Your order</h2><div class=i><div class=p style="background:#d9c7a3"></div><div>Linen throw<br><small style="color:#68716c">Sand, 130 × 170 cm</small></div></div><div class=i><div class=p style="background:#a9bfae"></div><div>Stoneware mug, set of 4<br><small style="color:#68716c">Moss</small></div></div><div class=l><span>Subtotal</span><b>€118.00</b></div><div class=l><span>Delivery</span><b>Free</b></div><div class=l style="font-size:18px"><b>Total</b><b>€118.00</b></div></div>`;
const OLD = page(1280, 800, `<div class=top>Atlas Store<small>Secure checkout</small></div><div class=w><div><div class=st><span class=on>1 Account</span><span>2 Delivery</span><span>3 Payment</span></div><h1>Create an account to continue</h1><div class=c><h2>Your details</h2><div class=r><div class=f>First name</div><div class=f>Last name</div></div><div class=f>Email address</div><div class=f>Password</div><div class=f>Repeat password</div></div><div class=b style="width:220px;background:#6d756f">Next step</div></div><div>${SUMMARY}</div></div>`, CHECK_CSS);
const NEW = page(1280, 800, `<div class=top>Atlas Store<small>Secure checkout</small></div><div class=w><div><h1>Checkout</h1><div class="b k">Pay with Apple Pay</div><div class=or>or pay by card</div><div class=c><h2>Contact</h2><div class=f>Email address</div></div><div class=c><h2>Delivery</h2><div class=r><div class=f>Name</div><div class=f>Postcode</div></div><div class=f>Address</div></div><div class=c style="margin-bottom:0"><h2>Card</h2><div class=f>Card number</div></div></div><div>${SUMMARY}<div class=b>Pay €118.00</div></div></div>`, CHECK_CSS);
const PHONE_CSS = `.t{padding:22px 22px 10px;font-weight:650;font-size:17px}.pp{padding:0 22px}.b{height:50px;border-radius:14px;background:#111;color:#fff;font-weight:600;display:grid;place-items:center;margin-bottom:14px}.c{background:#fff;border-radius:16px;padding:18px;margin-bottom:12px}.c b{display:block;margin-bottom:10px}.f{height:44px;border-radius:10px;background:#f1efe8;margin-bottom:8px;display:flex;align-items:center;padding:0 14px;color:#7a827d}`;
const PHONE = page(390, 780, `<div class=t>Checkout</div><div class=pp><div class=b>Pay with Apple Pay</div><div class=c><b>Contact</b><div class=f>Email address</div></div><div class=c><b>Delivery</b><div class=f>Name</div><div class=f>Address</div><div class=f>Postcode</div></div><div class=c><b>Card</b><div class=f>Card number</div></div><div class=b style="background:#1f5d45">Pay €118.00</div></div>`, PHONE_CSS);
const MAIL_CSS = `body{background:#ebe8df}.m{width:640px;margin:44px auto;background:#fff;border-radius:18px;overflow:hidden}.h{background:#1f5d45;color:#fff;padding:26px 36px;font-weight:650;font-size:20px}.b{padding:30px 36px}h1{font-size:26px;line-height:32px;letter-spacing:-.02em;margin-bottom:10px}.l{display:flex;justify-content:space-between;padding:12px 0;border-bottom:1px solid #eeebe2}.tt{font-size:20px;font-weight:650;border:0;padding-top:18px}.x{height:46px;border-radius:12px;background:#1f5d45;color:#fff;font-weight:600;display:grid;place-items:center;margin-top:20px}p{color:#4a534e}`;
const mail = (hero) => page(960, 720, `<div class=m><div class=h>Atlas Store</div><div class=b><h1>${hero}</h1><p>Order 20417, paid with Visa ending 4242.</p><div class=l style="margin-top:14px"><span>Linen throw, Sand</span><b>€64.00</b></div><div class=l><span>Stoneware mug, set of 4</span><b>€54.00</b></div><div class=l><span>Delivery</span><b>Free</b></div><div class="l tt"><span>Total</span><span>€118.00</span></div><div class=x>Track your order</div></div></div>`, MAIL_CSS);

/** Each drawn once, at its own size, by the headless Chrome the tests use. */
export function pictures() {
  const dir = mkdtempSync(join(tmpdir(), "an-pics-"));
  const shoot = (name, html, w, h) => {
    const src = join(dir, `${name}.html`), out = join(dir, `${name}.png`);
    writeFileSync(src, html);
    execFileSync(process.env.CHROME, ["--headless", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", `--window-size=${w},${h}`, `--screenshot=${out}`, `file://${src}`], { stdio: "ignore", timeout: 60_000 });
    return readFileSync(out);
  };
  try {
    return { before: shoot("before", OLD, 1280, 800), after: shoot("after", NEW, 1280, 800), phone: shoot("phone", PHONE, 390, 780), mail1: shoot("mail1", mail("Your receipt"), 960, 720), mail2: shoot("mail2", mail("Thanks, it is on its way"), 960, 720) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const PLAN_MD = `# Rollout plan

Checkout moves to one page. Orders, refunds and receipts keep the same addresses.

## Monday

| Time | Step | Owner |
| --- | --- | --- |
| 09:00 | Turn on for the first group | Release |
| 09:30 | Compare totals with the old page | Payments |
| 12:00 | Read support's first replies | Support |

## If something is off

1. Turn the flag off. It takes under a minute.
2. Orders in flight finish on the page they started on.
3. Payments re-runs the totals check before it goes back on.
`;
const REPORT_MD = `# Checkout trial, week one

The one-page checkout ran for 10% of visitors from 14 to 20 December.

## What moved

| Measure | Before | Trial |
| --- | --- | --- |
| Orders completed | 71.0% | 78.4% |
| Median time to pay | 1 min 52 s | 48 s |
| Card errors | 1.1% | 0.3% |

## What surprised us

- Four in ten people on a phone paid with Apple Pay.
- Guests came back to make an account after paying, not before.
- Two languages still wrap the address label onto a second line.

## Next

Arabic and Hebrew need a pass on small phones before the page goes to everyone.
`;

/** A second revision of a kept file, its first one already in. */
function revise(hub, { deliverable, thread, name, mime, bytes, summary }) {
  const att = uploadKept(hub, name, mime, bytes);
  const head = JSON.parse(execFileSync(process.env.PILL_HUB_BIN, ["read", "deliverables.get", J({ deliverable }), "--data", hub]).toString()).result;
  cmd(hub, "deliverable.commit_revision", { deliverable, content_ref: { kind: "attachment", attachment: att }, sha256: sha(bytes), byte_size: bytes.length, summary, expect_head: head.head?.id ?? head.deliverable?.head_revision }, thread);
}
const headOf = (hub, deliverable) => ((d) => d.head?.id ?? d.deliverable?.head_revision)(JSON.parse(execFileSync(process.env.PILL_HUB_BIN, ["read", "deliverables.get", J({ deliverable }), "--data", hub]).toString()).result);

const choice = (id, question, options, recommended, more = {}) => ({ id, kind: "choice", question, options: options.map(([oid, label, consequence]) => ({ id: oid, label, consequence })), ...(recommended ? { recommended } : {}), ...more });

/** Everything, raised once: what each thing is, by a short name. */
export function seedWorld(hub, pics) {
  const made = {};
  const log = [];
  /** A kind the hub of this build would not take is said and left out: the rest of the world stands. */
  const tried = (name, f) => {
    try {
      made[name] = f();
    } catch (e) {
      log.push(`${name}: ${String(e.message).slice(0, 700)}`);
    }
  };
  const project = madeId(cmd(hub, "project.create", { name: "Atlas Store" }));
  made.project = project;
  const scope = { kind: "project", project };
  const role = (name, more = {}) => madeId(cmd(hub, "role.create", { scope, name, harness: "claude-code", ...more }));
  const roles = { partners: role("Partners", { drafts_outward: true }) };
  const lead = madeId(cmd(hub, "thread.create", { project, title: "Checkout relaunch", harness: "claude-code" }));
  made.lead = lead;
  const threadOf = (title, r) => madeId(cmd(hub, "thread.create", { project, title, ...(r ? { role: r } : {}), harness: "claude-code" }, r ? lead : undefined));
  // The project's own threads ask the member themselves; a role's plain question goes to its Hive first.
  const T = { release: threadOf("One-page checkout"), pay: threadOf("Payments and refunds"), mail: threadOf("Receipt emails"), partners: threadOf("Northfield renewal", roles.partners), ops: threadOf("Store operations") };
  made.threads = T;
  const raise = (thread, body) => {
    const ask = askOf(cmd(hub, "ask.raise", body, thread));
    if (!ask?.id) throw new Error("no ask came back");
    return { id: ask.id, thread, title: body.title };
  };
  const pin = (what, list) => cmd(hub, "deliverable.pin", { ...what, deliverables: list.map((deliverable) => ({ deliverable, revision: headOf(hub, deliverable) })) });

  // ---- The files the agents made ----
  const png = "image/png";
  const D = {};
  D.checkout = registerKept(hub, { project, thread: T.release, name: "Checkout, desktop.png", mime: png, bytes: pics.before });
  revise(hub, { deliverable: D.checkout, thread: T.release, name: "Checkout, desktop.png", mime: png, bytes: pics.after, summary: "One page, Apple Pay first" });
  D.plan = registerKept(hub, { project, thread: T.release, name: "Rollout plan.md", mime: "text/markdown", bytes: Buffer.from(PLAN_MD) });
  D.phone = registerKept(hub, { project, thread: T.release, name: "Checkout, phone.png", mime: png, bytes: pics.phone });
  D.mail = registerKept(hub, { project, thread: T.mail, name: "Receipt email.png", mime: png, bytes: pics.mail1 });
  revise(hub, { deliverable: D.mail, thread: T.mail, name: "Receipt email.png", mime: png, bytes: pics.mail2, summary: "Warmer opening line" });
  D.report = registerKept(hub, { project, thread: T.release, name: "Checkout trial report.md", mime: "text/markdown", bytes: Buffer.from(REPORT_MD) });
  made.files = D;

  // ---- Asks already decided, so the Inbox and its history have some past ----
  tried("decided", () => {
    const a = raise(T.release, {
      title: "Settle the checkout trial",
      context: "The trial needs a size, a length and someone to call it off. Payments is ready to start on Monday.\n\n## What I checked\nBoth pages share one order table, so a visitor can move between them without losing a basket.",
      parts: [
        choice("size", "How many visitors see the new page?", [["ten", "One in ten", "About 900 orders in a week, enough to read the difference."], ["half", "Half", "A faster answer, and twice the calls if it goes wrong."], ["staff", "Staff only", "Safe, and it tells us nothing about real orders."]], "ten"),
        choice("stop", "What ends the trial early?", [["errors", "Card errors over 1%", "Turns itself off within a minute."], ["orders", "Fewer orders than usual", "Needs a day of data first."]], "errors", { several: true }),
        { id: "note", kind: "text", required: false, question: "Anything support should know?" },
      ],
    });
    cmd(hub, "ask.answer", { ask: a.id, part: "size", value: { kind: "chosen", options: ["ten"] }, note: "Keep it to the EU store for the first two days." });
    cmd(hub, "ask.answer", { ask: a.id, part: "stop", value: { kind: "chosen", options: ["errors", "orders"] } });
    return a;
  });
  tried("dismissed", () => {
    const a = raise(T.ops, { title: "Pick a new parcel box size", context: "The mugs ship in a box made for lamps.", parts: [choice("box", "Which box?", [["s", "Small", "Fits one set."], ["m", "Medium", "Fits two sets, a little loose."]], "s")] });
    cmd(hub, "ask.withdraw", { ask: a.id, note: "The supplier changes boxes in January. Ask me then." });
    return a;
  });

  // ---- One specialized ask of each kind ----
  tried("approve", () => {
    const a = raise(T.mail, { title: "Sign off the new receipt email", context: "Every order sends this email. The new one opens warmer and puts tracking one press away.", parts: [{ id: "ok", kind: "approve", action: "Send the new receipt email from today", does: "Replaces the receipt every customer gets after they pay.", where: "Order emails, all four languages", undo: "Switch back to the old template, in under a minute." }] });
    pin({ ask: a.id }, [D.mail]);
    return a;
  });
  tried("spend", () => raise(T.ops, { title: "Buy the product photos for spring", context: "The spring range has no photos yet, and the page goes live on 2 March.", parts: [{ id: "buy", kind: "spend", vendor: "Northlight Studio", item: "Twelve product photos, 24-month licence", amount: 184000, currency: "EUR", how_often: "once" }] }));
  tried("draft", () => {
    const thread = T.partners;
    const form = Buffer.from("month,seats,orders\n2026-10,38,1204\n2026-11,41,1388\n2026-12,44,1502\n");
    return raise(thread, {
      title: "Reply to Dana about the renewal",
      context: "Dana asked for the order form and the usage numbers before Friday.",
      parts: [{ id: "mail", kind: "outward_draft", channel: "email", to: ["dana.kim@northfield.example"], cc: ["finance@northfield.example"], subject: "Q1 renewal: order form and usage", body: "Hi Dana,\n\nHere is the order form for the renewal, with the usage numbers you asked for on Tuesday.\n\nThe new term starts on 1 January. If anything in the form looks off, reply here and I will send a corrected copy before Friday.\n\nThanks,\nSam", from_label: "Sam Rivera <sam@atlas.example>", integration_id: "fastmail", attachments: [{ name: "usage-q4.csv", attachment: uploadKept(hub, "usage-q4.csv", "text/csv", form), media_type: "text/csv", size: form.length }] }],
    });
  });
  tried("rule", () => {
    const a = askOf(cmd(hub, "settings.propose", { title: "Add a rule for refunds", context: "Two refunds went out in the wrong currency this month. This makes payments check before one is sent.", changes: [{ change: { name: "rule.add", args: { scope, text: "Check the currency of the original charge before sending any refund, and say it in the refund's note." } }, why: "Two refunds went out in the wrong currency" }] }, lead));
    if (!a?.id) throw new Error("no ask came back");
    return { id: a.id, thread: lead, title: "Add a rule for refunds" };
  });
  tried("preflight", () => raise(T.pay, { title: "Refund the duplicate Northfield charge", context: "The card was charged twice for the same invoice.", parts: [{ id: "refund", kind: "preflight_approval", action: "Refund charge", target: "Northfield Supply, duplicate charge", undo: "A refund cannot be taken back: charge again to reverse it", category: "finance", integration_id: "stripe", facts: [{ label: "Customer", value: "Northfield Supply" }, { label: "Card", value: "Visa ending 4242" }, { label: "Reason", value: "Duplicate" }], line_items: [{ description: "Annual plan, duplicate", amount: 129000 }], totals: { currency: "EUR", total: 129000 }, outward_kind: "payment" }] }));
  tried("secret", () => raise(T.ops, { title: "Add the parcel carrier's key", context: "Labels print once the carrier's key is in the vault. Nobody else sees it.", parts: [{ id: "key", kind: "secret", name: "PARCEL_API_KEY", what: "The carrier's API key, with permission to make labels", service: "Parcel One", setup_url: "https://parcel.example/settings/keys", env: "PARCEL_API_KEY" }] }));
  tried("file", () => raise(T.pay, { title: "Upload the November bank statement", context: "Two payouts do not match the ledger, and the statement settles which is right.", parts: [{ id: "pdf", kind: "file", question: "The statement for November, as a PDF", accept: [".pdf"] }] }));
  tried("cua", () => raise(T.ops, { title: "Fill in the customs form on the MacBook", context: "The customs site has no API, so the form is filled in Safari.", parts: [{ id: "cua", kind: "computer_use", what: "Fill in the customs form in Safari", permissions: ["screen_recording"], node: rows(hub, "node")[0]?.id }] }));
  tried("gate", () => raise(T.ops, { title: "Post tonight's maintenance on the status page", gate: "outside", context: "Search is rebuilt tonight from 22:00, and results may be missing for about 30 minutes.", parts: [{ id: "post", kind: "approve", action: "Post a note on the status page", does: "Says search is rebuilt tonight from 22:00, for about 30 minutes.", where: "The public status page", undo: "Take the note down." }] }));

  tried("two", () => raise(threadOf("Winter sale"), { title: "Set up the winter sale", context: "The sale starts on 4 January. Prices are loaded, and two things are left to pick.", parts: [choice("len", "How long does it run?", [["ten", "Ten days", "Ends before the spring range arrives."], ["week", "One week", "Less stock to hold back."]], "ten"), choice("ship", "What does delivery cost?", [["free", "Free over €50", "Most orders already pass it."], ["all", "Free for everyone", "Costs about €900 over the sale."]], "free")] }));
  // ---- One to answer on its card for each picture (a frame, a theme): what a thread keeps of an answered ask ----
  tried("receipts", () =>
    Object.fromEntries(
      [["desk", 600], ["tablet", 400], ["phone", 250]].flatMap(([frame, n]) =>
        [["ink", "gift wrap"], ["paper", "gift card sleeves"]].map(([mode, what]) => [
          `${frame}-${mode}`,
          raise(threadOf(`${what === "gift wrap" ? "Gift wrap" : "Gift cards"}, ${n}`), { title: `Buy the ${what} for the sale`, context: "Stock runs out on the second day of the sale.", parts: [{ id: "buy", kind: "spend", vendor: "Paperline", item: `${n} pieces, recycled`, amount: n * 36, currency: "EUR", how_often: "once" }] }),
        ]),
      ),
    ),
  );

  // ---- The one that weighs several questions, with files to judge: raised last, so it is the newest ----
  tried("big", () => {
    const a = raise(T.release, {
      title: "Ship the one-page checkout on Monday",
      blocking: true,
      context: "The one-page checkout did better than the old one in every measure of the trial. Support needs a day's notice before customers see it, so the plan has to be settled today.\n\n## What changed\n- One page in place of three steps, with no account needed\n- Apple Pay first on phones that have it\n- Refunds and receipts keep the same addresses\n\n## What I would watch\nArabic and Hebrew. The address label still wraps onto a second line on small phones, and the fix lands on Wednesday.",
      figures: [
        { label: "Orders completed", value: "78.4%", note: "71.0% on the old page" },
        { label: "Median time to pay", value: "48 s", note: "1 min 52 s before" },
        { label: "Card errors", value: "0.3%", note: "1.1% before" },
      ],
      not_measured: [{ kind: "not_checked", text: "Refunds in a second currency. The trial had none." }],
      plan: [{ text: "Turn it on for the first group at 09:00 on Monday.", stops_if: "card errors pass 1%." }, { text: "Move everyone over a week later.", stops_if: "support sees a new kind of complaint." }],
      parts: [
        choice("roll", "How does it go out?", [["stages", "In stages over a week", "A quarter of visitors on Monday, everyone by the 11th. A fault reaches fewer people."], ["all", "Everyone on Monday", "Done in a day. A fault reaches every order until it is turned off."], ["wait", "Wait for the language fix", "Goes out on Thursday. Misses the January sale's first three days."]], "stages"),
        choice("old", "What happens to the old checkout?", [["keep", "Keep it for two weeks", "One switch brings it back. Costs a second set of tests until then."], ["drop", "Remove it on Monday", "Less to look after, and going back takes a release."]], "keep"),
        { id: "first", ...choice("first", "Who goes first?", [["eu", "The EU store", "Where the trial ran, so the numbers compare."], ["all", "A quarter of every store", "Finds language faults sooner."]], "eu"), when: { selected: { part: "roll", option: "stages" } } },
        { id: "tell", kind: "text", required: false, question: "Anything support should tell customers?" },
      ],
    });
    pin({ ask: a.id }, [D.checkout, D.plan]);
    return a;
  });

  // ---- Notices: one that delivers files, one that delivers a picture, one in words ----
  const notice = (thread, key, text, files = [], links) => {
    cmd(hub, "notice.post", { project, thread, key, text, ...(links ? { links } : {}) }, thread);
    const id = rows(hub, "notice").find((n) => String(n.key ?? "").endsWith(key))?.id;
    if (!id) throw new Error("no notice came back");
    if (files.length) pin({ notice: id }, files);
    return { id, thread };
  };
  tried("plain", () => notice(T.ops, "an-plain", "Search is back to normal after last night's rebuild\n\nThe rebuild finished at 22:41, 11 minutes later than planned, because the image index was larger than expected. No searches failed.\n\n## What changed\n- **Results load in 90 ms**, down from 340 ms\n- Misspelled product names now find the right product\n- Out-of-stock products sort last\n\nI'll run the same check again after the January sale starts."));
  tried("single", () => notice(T.mail, "an-single", "The receipt email is ready in all four languages\n\nIt opens warmer, and tracking is one press away.", [D.mail]));
  tried("rich", () => notice(T.release, "an-rich", "The checkout trial is done, and the new page won\n\nIt ran for a week with one visitor in ten. More people finished their order, in less than half the time, and card errors fell. The full numbers are in the report.\n\n- **Orders completed:** 78.4%, from 71.0%\n- **Median time to pay:** 48 s, from 1 min 52 s\n- **Card errors:** 0.3%, from 1.1%", [D.report, D.checkout, D.phone]));
  made.log = log;
  return made;
}
