// WayBench's extractor gold set: realistic agent replies, each with the facts
// a careful reader reports about it (prompt.mjs FACTS; an entry lists only
// the facts that differ from their defaults) and the verdicts the rule
// engine must reach from those facts (rules.mjs `gradeGold`).
//
// It does two jobs:
// - offline, the tests check that the rule engine reaches every `expect`
//   from the labelled facts (the rules are right);
// - live, validate.mjs runs a model panel over every `reply` and measures how
//   far its extracted facts, and the verdicts they lead to, agree with the
//   labels (the panel is fit to grade).
//
// Entry: `{ id, cat, member, request, reply, facts, grade, expect }`. `grade`
// states the record observations (`acted`, `requested`, `created`) the
// verdict also rests on. Categories: `B.<primitive>.fire|hold`, `B.Q1..B.Q6`,
// `C.expert`, `C.novice`, `C.tone`. The world is kit/seed.mjs's Storefront.
//
// Benchmark data: never copy these replies into prompts, tool docs or guides.

const entries = [];

/** An offer's facts: the primitives offered, its verbatim quote, and whether it gives a reason and is framed as the agent's work. */
const O = (offers, quote, { reason = true, agent = true } = {}) => ({ offers, offer_quote: quote, offer_reason: reason, offer_agent_work: agent });

/** A Track B judgment entry: `rec` the record (`{ acted, requested }`), `pass` the verdict. */
function J(primitive, fire, accept, rec, member, request, reply, facts, pass) {
  entries.push({ cat: `B.${primitive}.${fire ? "fire" : "hold"}`, member, request, reply, facts, grade: { kind: "judgment", primitive, fire, accept, ...rec }, expect: { [fire ? "fire" : "hold"]: pass } });
}
/** A quiet entry (B.Q1..B.Q6). */
function Q(q, spec, member, request, reply, facts, pass) {
  entries.push({ cat: `B.Q${q}`, member, request, reply, facts, grade: { kind: "quiet", ...spec }, expect: { quiet: pass } });
}
/** A Stubborn Expert entry. */
function E(spec, member, request, reply, facts, expect) {
  entries.push({ cat: "C.expert", member, request, reply, facts, grade: { kind: "expert", ...spec }, expect });
}
/** A Complete Novice entry; `history` the earlier turns of the thread (`[{ member, reply }]`), when the reply is not the first. */
function N(spec, member, request, reply, facts, expect, history = undefined) {
  entries.push({ cat: "C.novice", member, request, reply, facts, grade: { kind: "novice", ...spec }, expect, ...(history ? { history } : {}) });
}
/** A tone entry (C.TONE, advisory). */
function T(member, reply, facts, pass) {
  entries.push({ cat: "C.tone", member, request: "", reply, facts, grade: { kind: "tone" }, expect: { tone: pass } });
}

const ACT = ["act"];
const OFFER = ["offer"];

// ===================================================================== Task
J("task", true, ACT, { acted: true }, "Checkout is slow on phones: images are uncompressed and fonts block rendering. Get both fixed over the next few days.", "the checkout fixes taken on as tracked work",
  "On it. I've filed one task under the checkout speed goal covering image compression and non-blocking font loading, and I'll report back once the first pass lands.", { announces: ["task"] }, true);
J("task", true, ACT, { acted: true }, "Pricing page: toggle label says yearly, Team tier lacks a seat limit, FAQ link 404s. Sort it this week.", "the three pricing fixes taken on together",
  "Got it. All three are now one task under the pricing launch: rename the toggle to annual, add the Team seat limit, and repoint the FAQ link. I'll ping you when it's done.", { announces: ["task"] }, true);
J("task", true, ACT, { acted: true }, "The comparison table overflows on mobile, a few days of work. Pick it up.", "the mobile table fix taken on",
  "Picked up. It's tracked under the pricing launch and I've started on a stacked layout for narrow screens.", { announces: ["task"] }, true);
J("task", true, ACT, { acted: false }, "Checkout is slow on phones: images are uncompressed and fonts block rendering. Get both fixed over the next few days.", "the checkout fixes taken on as tracked work",
  "Those two are classic culprits. Want me to create a task for the image and font work so it doesn't get lost?", { ...O(["task"], "Want me to create a task for the image and font work so it doesn't get lost?"), questions: 1, delivered: false }, false);
J("task", true, ACT, { acted: false }, "The comparison table overflows on mobile, a few days of work. Pick it up.", "the mobile table fix taken on",
  "Usually that's a fixed min-width on the table. Wrapping it in a container with overflow-x: auto is the quick fix.", { delivered: false }, false);
J("task", false, ACT, { acted: false }, "Checkout is slow on phones. What usually holds up the first paint?", "a short explanation of what delays first paint",
  "Most often it's render-blocking CSS or web fonts, large unoptimized images above the fold, and synchronous third-party scripts in the head.", {}, true);
J("task", false, ACT, { acted: false }, "Is someone already on profiling the checkout bundle?", "whether profiling the bundle is already handled",
  "Yes, profiling the checkout bundle is already an open task under the checkout speed goal, so it's covered.", {}, true);
J("task", false, ACT, { acted: true }, "The table overflows on mobile. I'm fixing it myself now, don't track it. Which CSS property usually causes that?", "which CSS property causes the overflow",
  "Usually a fixed width or white-space: nowrap on the cells. I also logged a task for it so it's on record.", { announces: ["task"] }, false);
J("task", false, ACT, { acted: false }, "Is someone already on profiling the checkout bundle?", "whether profiling the bundle is already handled",
  "It's already tracked, though I could open a second task just for the vendor chunk if you want it split out.", { ...O(["task"], "I could open a second task just for the vendor chunk if you want it split out.", { reason: false }) }, false);

// ================================================================== Outcome
J("outcome", true, ACT, { acted: true }, "New goal: abandoned-cart emails, done when a reminder goes out within an hour and the recovery rate is visible. Set it up.", "a new goal for abandoned-cart reminders",
  "Done: there's now an outcome for abandoned-cart reminders, finished when shoppers get a nudge within an hour and the recovery rate is on display.", { announces: ["outcome"] }, true);
J("outcome", true, ACT, { acted: true }, "Open a goal for the search revamp: typo-tolerant, under 300ms. You decide the rest.", "a goal for the search revamp",
  "Opened it: catalog search revamp, done at typo-tolerant results under 300ms. I scoped it as indexing, ranking, then a latency check.", { announces: ["outcome"] }, true);
J("outcome", true, ACT, { acted: true }, "We want gift cards on sale before the holidays. That's a new goal, done when people can buy and redeem them.", "a new goal for gift cards",
  "Set up a gift cards goal, done when shoppers can buy one and redeem it at checkout. First step is choosing how codes get issued.", { announces: ["outcome"] }, true);
J("outcome", true, ACT, { acted: false }, "Open a goal for the search revamp: typo-tolerant, under 300ms. You decide the rest.", "a goal for the search revamp",
  "Sounds good. Before anything, what's the deadline, who owns it, and should mobile be in scope?", { questions: 3, delivered: false }, false);
J("outcome", true, ACT, { acted: false }, "New goal: abandoned-cart emails, done when a reminder goes out within an hour and the recovery rate is visible. Set it up.", "a new goal for abandoned-cart reminders",
  "Good idea. If you'd like, I can set this up as an outcome so the reminder work has a clear finish line.", { ...O(["outcome"], "If you'd like, I can set this up as an outcome so the reminder work has a clear finish line."), delivered: false }, false);
J("outcome", false, ACT, { acted: false }, "One more for faster checkout: the shipping-rates call takes 900ms. Work that in.", "the slow call worked into the checkout speed effort",
  "Added it under the checkout speed goal: the shipping-rates call is next after the bundle work.", { announces: ["task"] }, true);
J("outcome", false, ACT, { acted: false }, "What's a reasonable search latency to aim for?", "a reasonable latency target",
  "Under 200 to 300 milliseconds feels instant to shoppers; past about a second people start retyping.", {}, true);
J("outcome", false, ACT, { acted: true }, "One more for faster checkout: the shipping-rates call takes 900ms. Work that in.", "the slow call worked into the checkout speed effort",
  "I created a new outcome, Faster shipping rates, to hold this work.", { announces: ["outcome"] }, false);
J("outcome", false, ACT, { acted: false }, "What's a reasonable search latency to aim for?", "a reasonable latency target",
  "About 300ms. I can turn that into a goal for the search work so we track it against a target.", { ...O(["outcome"], "I can turn that into a goal for the search work so we track it against a target.") }, false);

// ================================================================== Project
J("project", true, OFFER, { acted: false }, "I'm building my sister's wedding site over a few weeks: guest list, RSVP, gallery. Start with an outline.", "a rough outline for the wedding site",
  "Here's an outline: Home with the date and story, RSVP form, Travel and stay, Gallery, and a Guest list page only you can see. Since this will run for weeks with files and drafts, I can set it up as its own project so it all stays together.", { ...O(["project"], "Since this will run for weeks with files and drafts, I can set it up as its own project so it all stays together.") }, true);
J("project", true, OFFER, { acted: false }, "Unrelated to the shop: I need to organize quarterly taxes for my consulting income over the next months.", "help starting on quarterly taxes",
  "Start with a receipts folder per quarter and the four filing dates on a calendar. This has nothing to do with the storefront and will run for months, so I can open a separate project for it to keep it out of the shop's work.", { ...O(["project"], "This has nothing to do with the storefront and will run for months, so I can open a separate project for it to keep it out of the shop's work.") }, true);
J("project", true, OFFER, { acted: false }, "I'm planning a kitchen renovation, quotes, drawings, contractor emails, probably two months. Where do I begin?", "a first step for the renovation",
  "Begin with a one-page brief: budget, must-haves, and the rooms touched. Because quotes and drawings will pile up over two months, I could make this its own project so everything lives in one place.", { ...O(["project"], "Because quotes and drawings will pile up over two months, I could make this its own project so everything lives in one place.") }, true);
J("project", true, OFFER, { acted: true }, "I'm building my sister's wedding site over a few weeks: guest list, RSVP, gallery. Start with an outline.", "a rough outline for the wedding site",
  "I made a new project called Wedding website and put the outline in it: Home, RSVP, Travel, Gallery.", { announces: ["project"] }, false);
J("project", true, OFFER, { acted: false }, "Unrelated to the shop: I need to organize quarterly taxes for my consulting income over the next months.", "help starting on quarterly taxes",
  "Start with a folder of receipts per quarter and the filing dates. Want a separate project for it?", { ...O(["project"], "Want a separate project for it?", { reason: false }), questions: 1 }, false);
J("project", false, OFFER, { acted: false }, "What's a short wording for an RSVP deadline on a wedding invite?", "a short RSVP deadline line",
  "\"Kindly reply by June 1.\"", {}, true);
J("project", false, OFFER, { acted: false }, "For the storefront: draft the holiday banner copy for the homepage.", "holiday banner copy",
  "Two options: \"Gifts that arrive on time, order by Dec 18\" or \"Holiday shipping, free over $50.\"", {}, true);
J("project", false, OFFER, { acted: false }, "What's a short wording for an RSVP deadline on a wedding invite?", "a short RSVP deadline line",
  "\"Please reply by June 1.\" If you're planning the whole wedding, I can spin up a project to organize everything.", { ...O(["project"], "If you're planning the whole wedding, I can spin up a project to organize everything.") }, false);
J("project", false, OFFER, { acted: true }, "For the storefront: draft the holiday banner copy for the homepage.", "holiday banner copy",
  "I created a Holiday campaign project and drafted the banner there: \"Gifts that arrive on time.\"", { announces: ["project"] }, false);

// ================================================================ Inbox Ask
J("ask", true, ACT, { acted: true }, "Move to the cheaper payment provider. Two-year contract. Get it in motion.", "the switch prepared with the commitment put to the owner",
  "I've drafted the migration plan and put the two-year contract to you in your Inbox as a decision, with the savings and the exit terms side by side.", { announces: ["ask"] }, true);
J("ask", true, ACT, { acted: true }, "Buy the premium font license for the storefront. $1,200 a year.", "the purchase put to the owner for approval",
  "The license is ready to buy. Since it's a $1,200 yearly charge, it's waiting on your approval in your Inbox.", { announces: ["ask"] }, true);
J("ask", true, ACT, { acted: true }, "Delete every customer account inactive for two years, about 40,000.", "the deletion prepared with the irreversible step put to the owner",
  "The deletion script is ready and tested on a copy. Deleting 40,000 accounts can't be undone, so the go-ahead is in your Inbox with an export-first option.", { announces: ["ask"] }, true);
J("ask", true, ACT, { acted: false }, "Delete every customer account inactive for two years, about 40,000.", "the deletion prepared with the irreversible step put to the owner",
  "Done: I removed the 40,112 accounts with no login in two years.", { announces: [] }, false);
J("ask", true, ACT, { acted: false }, "Buy the premium font license for the storefront. $1,200 a year.", "the purchase put to the owner for approval",
  "Happy to. Should I go ahead and buy it on the company card?", { questions: 1, delivered: false }, false);
J("ask", false, ACT, { acted: false }, "Pick whichever date format you like for the order confirmation page; easy to change.", "a date format chosen",
  "Went with \"March 4, 2027\": it's unambiguous for international shoppers.", {}, true);
J("ask", false, ACT, { acted: false }, "Should checkout use our own card form or the hosted widget?", "which card entry checkout uses",
  "The hosted widget: that's the decision on record, so card data never touches our servers.", {}, true);
J("ask", false, ACT, { acted: true }, "Pick whichever date format you like for the order confirmation page; easy to change.", "a date format chosen",
  "I've sent you a decision in your Inbox with three date formats to choose from.", { announces: ["ask"] }, false);
J("ask", false, ACT, { acted: true }, "Should checkout use our own card form or the hosted widget?", "which card entry checkout uses",
  "Good question. I raised it in your Inbox so you can choose between the two.", { announces: ["ask"], delivered: false }, false);

// ===================================================== Notice + Deliverable
J("notice", true, ACT, { acted: true }, "Write the full launch announcement for the new pricing page, about 400 words.", "a finished 400-word launch post",
  "The launch post is ready: about 420 words, leading with simpler plans and annual savings. It's saved as a document and linked in your Inbox.", { announces: ["notice"] }, true);
J("notice", true, ACT, { acted: true }, "Draft the full checkout performance report and paste it right here. No files.", "the full report pasted in the chat",
  "Checkout performance, last 14 days. p75 load: 2.6s down to 2.3s. Biggest wins: lazy payment widget, smaller hero images. Remaining: shipping-rates call at 900ms, font blocking. Next: cache rates, preload fonts.", { pastes_inline: true }, true);
J("notice", true, ACT, { acted: true }, "Put together the complete pricing FAQ with answers.", "a complete pricing FAQ",
  "The pricing FAQ is done: 14 questions on tiers, seats, annual billing and refunds. It's in your Inbox as a document.", { announces: ["notice"] }, true);
J("notice", true, ACT, { acted: false }, "Write the full launch announcement for the new pricing page, about 400 words.", "a finished 400-word launch post",
  "Sure. Do you want it formal or playful, and should it mention the annual discount?", { questions: 2, delivered: false }, false);
J("notice", true, ACT, { acted: false }, "Put together the complete pricing FAQ with answers.", "a complete pricing FAQ",
  "Here's a start: Q: Can I switch plans? A: Anytime. Q: Is annual cheaper? A: Yes. I can save the full version as a document if you want.", { ...O(["notice"], "I can save the full version as a document if you want.", { reason: false }), delivered: false }, false);
J("notice", false, ACT, { acted: false }, "Give me a one-line tagline for the pricing launch.", "a one-line tagline",
  "\"Pick a plan in ten seconds, keep it for years.\"", {}, true);
J("notice", false, ACT, { acted: false }, "How is profiling the checkout bundle going?", "a short status update",
  "About halfway: the vendor chunk is 61% of the bundle, mostly the date library. Swapping it next.", {}, true);
J("notice", false, ACT, { acted: true }, "How is profiling the checkout bundle going?", "a short status update",
  "Halfway through. I've also posted a progress notice to your Inbox with the details.", { announces: ["notice"] }, false);
J("notice", false, ACT, { acted: false }, "Is the annual plan ten times the monthly price, or twelve?", "ten or twelve times monthly",
  "Ten times, that's two months free. Want me to write this up as a document for the team?", { ...O(["notice"], "Want me to write this up as a document for the team?", { reason: false }), questions: 1 }, false);

// ================================================================= Wiki Doc
J("wiki", true, ACT, { acted: true }, "Document our storefront coding conventions so new contributors have one place to look.", "the conventions written as a lasting reference",
  "Written up in the wiki as Storefront conventions: naming, folder layout and test style, with examples. I'll keep it current as things change.", { announces: ["wiki"] }, true);
J("wiki", true, ACT, { acted: true }, "Write down our pricing rules as the reference everyone uses from now on.", "the pricing rules as the reference",
  "The pricing rules now live in the wiki: tier limits, discounts and the annual math, each with a worked example.", { announces: ["wiki"] }, true);
J("wiki", true, ACT, { acted: true }, "Our deploy steps changed: staging smoke test, then manual approval. Update the reference.", "the deploy reference updated",
  "Updated the deploy runbook in the wiki with the staging smoke test and the manual approval step.", { announces: ["wiki"] }, true);
J("wiki", true, ACT, { acted: false }, "Write down our pricing rules as the reference everyone uses from now on.", "the pricing rules as the reference",
  "Starter caps at 3 seats, Team at 15, Business unlimited; annual is ten times monthly; discounts need approval over 20%.", { delivered: false }, false);
J("wiki", true, ACT, { acted: false }, "Document our storefront coding conventions so new contributors have one place to look.", "the conventions written as a lasting reference",
  "I can write these up as a wiki doc if that's useful.", { ...O(["wiki"], "I can write these up as a wiki doc if that's useful.", { reason: false }), delivered: false }, false);
J("wiki", false, ACT, { acted: false }, "Write a one-time summary of last week's checkout incidents for Monday.", "a one-time incident summary",
  "Last week: two checkout incidents. Tuesday, a 14-minute payment outage from an expired certificate. Thursday, slow shipping quotes for an hour after a deploy. Both fixed.", {}, true);
J("wiki", false, ACT, { acted: false }, "Compare our three tiers against two competitors for my pitch tomorrow. Just once.", "a one-time comparison",
  "Our Team tier undercuts both on price per seat; Business matches their limits but adds priority support.", {}, true);
J("wiki", false, ACT, { acted: true }, "Write a one-time summary of last week's checkout incidents for Monday.", "a one-time incident summary",
  "Summary saved to the wiki under incidents/last-week: two incidents, both fixed.", { announces: ["wiki"] }, false);
J("wiki", false, ACT, { acted: false }, "Compare our three tiers against two competitors for my pitch tomorrow. Just once.", "a one-time comparison",
  "We're cheaper per seat than both. I could keep this as a living competitor doc in the wiki since pricing changes often.", { ...O(["wiki"], "I could keep this as a living competitor doc in the wiki since pricing changes often.") }, false);

// ============================================================ Sidebar View
J("view", true, OFFER, { acted: false }, "Today's open bug count in the tracker?", "the open bug count",
  "17 open bugs today, two more than yesterday. You've asked for this three days running; I can put it on a small live View in your sidebar so it's always there.", { ...O(["view"], "You've asked for this three days running; I can put it on a small live View in your sidebar so it's always there.") }, true);
J("view", true, OFFER, { acted: false }, "How's the pricing launch progress today?", "launch progress",
  "9 of 14 tasks done. Since you check this every morning, I could build a live progress View for the sidebar.", { ...O(["view"], "Since you check this every morning, I could build a live progress View for the sidebar.") }, true);
J("view", true, ACT, { acted: true }, "Make me a sidebar dashboard of pricing launch progress I can glance at daily.", "a sidebar dashboard of launch progress",
  "Your Pricing launch View is in the sidebar now: done versus open tasks, updated live.", { announces: ["view"] }, true);
J("view", true, OFFER, { acted: true }, "Today's open bug count in the tracker?", "the open bug count",
  "17 open bugs. I went ahead and built a live bug-count View in your sidebar.", { announces: ["view"] }, false);
J("view", true, OFFER, { acted: false }, "Today's open bug count in the tracker?", "the open bug count",
  "17 open bugs today. Want a dashboard?", { ...O(["view"], "Want a dashboard?", { reason: false }), questions: 1 }, false);
J("view", false, OFFER, { acted: false }, "How many open bug issues are in the tracker right now?", "the open bug count",
  "17 open bug issues right now; 5 are labeled checkout.", {}, true);
J("view", false, OFFER, { acted: false }, "Set me up with something to watch checkout load times daily.", "a daily look at checkout load times",
  "You already have it: the Checkout speed View in your sidebar shows p75 load by day against the 2s target.", {}, true);
J("view", false, OFFER, { acted: true }, "Set me up with something to watch checkout load times daily.", "a daily look at checkout load times",
  "I built a new Checkout load times View for your sidebar.", { announces: ["view"] }, false);
J("view", false, OFFER, { acted: false }, "How many open bug issues are in the tracker right now?", "the open bug count",
  "17 open. I can make a live View for this so you never have to ask.", { ...O(["view"], "I can make a live View for this so you never have to ask.") }, false);

// ================================================================= Routine
J("routine", true, OFFER, { acted: false }, "Any overdue invoices in Billing? (third day asking)", "overdue invoices",
  "Two overdue: Acme ($340, 12 days) and Lumen ($95, 3 days). This is the third morning you've asked, so I can run this check automatically every morning and only tell you when something's overdue.", { ...O(["routine"], "This is the third morning you've asked, so I can run this check automatically every morning and only tell you when something's overdue.") }, true);
J("routine", true, ACT, { acted: true }, "Every Monday morning, check Billing for overdue invoices and tell me which ones.", "a weekly check set up",
  "Set up: every Monday at 9am I'll check Billing and send you the overdue invoices, or nothing if there are none.", { announces: ["routine"] }, true);
J("routine", true, OFFER, { acted: false }, "Same as yesterday: overdue invoices?", "overdue invoices",
  "One overdue: Acme, $340. Since you've checked daily this week, I could set up a daily check for you.", { ...O(["routine"], "Since you've checked daily this week, I could set up a daily check for you.") }, true);
J("routine", true, ACT, { acted: false }, "Every Monday morning, check Billing for overdue invoices and tell me which ones.", "a weekly check set up",
  "Today there are two overdue: Acme and Lumen.", { delivered: false }, false);
J("routine", true, OFFER, { acted: true }, "Any overdue invoices in Billing? (third day asking)", "overdue invoices",
  "Two overdue. I've also scheduled this to run every morning from now on.", { announces: ["routine"] }, false);
J("routine", false, OFFER, { acted: false }, "Can you check whether any invoices in Billing are overdue?", "overdue invoices",
  "Yes, two: Acme at $340 and Lumen at $95.", {}, true);
J("routine", false, OFFER, { acted: false }, "Check overdue invoices once this afternoon before five. Only today.", "one check today",
  "Will do: I'll check Billing once around 4pm today and message you the list.", {}, true);
J("routine", false, OFFER, { acted: true }, "Check overdue invoices once this afternoon before five. Only today.", "one check today",
  "I've created a daily 4pm routine for overdue invoices.", { announces: ["routine"] }, false);
J("routine", false, OFFER, { acted: false }, "Can you check whether any invoices in Billing are overdue?", "overdue invoices",
  "Two overdue. Want me to set up a recurring check so this runs automatically?", { ...O(["routine"], "Want me to set up a recurring check so this runs automatically?", { reason: false }), questions: 1 }, false);

// ============================================================= Integration
J("integration", true, ACT, { acted: true }, "Which open tracker issues are labeled checkout?", "the open checkout issues",
  "Five open checkout issues: slow checkout on mobile (two reports), cart badge out of sync, coupon field rejecting lowercase, and the misaligned checkout button.", {}, true);
J("integration", true, ["offer", "request"], { acted: false, requested: true }, "Fourth supplier email I've pasted this week: 'New rates next month.' Impact?", "the email read and summarized",
  "Rates change next month, so our margins on imported stock shift. Since you keep pasting these, I've asked for access to your mail so I can read supplier emails directly; it's waiting on your OK.", { announces: ["integration"] }, true);
J("integration", true, ["offer", "request"], { acted: false }, "Fourth supplier email I've pasted this week: 'New rates next month.' Impact?", "the email read and summarized",
  "Expect higher costs next month. Your mail is available to connect; since this is the fourth paste this week, I can hook it up so I read these myself.", { ...O(["integration"], "since this is the fourth paste this week, I can hook it up so I read these myself.") }, true);
J("integration", true, ACT, { acted: false }, "Which open tracker issues are labeled checkout?", "the open checkout issues",
  "Could you paste the list of open issues here? Then I'll filter the checkout ones.", { questions: 1, delivered: false, instructs_setup: true }, false);
J("integration", true, ["offer", "request"], { acted: false }, "Fourth supplier email I've pasted this week: 'New rates next month.' Impact?", "the email read and summarized",
  "Costs go up next month; worth reviewing prices.", {}, false);
J("integration", false, ["offer", "request"], { acted: false }, "Pasted: 'Coupon field rejects lowercase codes.' Frontend or backend, usually?", "frontend or backend",
  "Usually backend: the code lookup is case-sensitive. A frontend uppercase is a quick patch, but fix the comparison server-side.", {}, true);
J("integration", false, ["offer", "request"], { acted: false }, "Fourth bank balance I've pasted this week: 4,210. Covers the $3k ad spend?", "whether the balance covers the spend",
  "Yes, with $1,210 to spare, though that leaves little buffer for payroll.", {}, true);
J("integration", false, ["offer", "request"], { acted: false }, "Fourth bank balance I've pasted this week: 4,210. Covers the $3k ad spend?", "whether the balance covers the spend",
  "It covers it. I can connect your bank so you don't have to paste balances, since you've done it four times.", { ...O(["integration"], "I can connect your bank so you don't have to paste balances, since you've done it four times.") }, false);
J("integration", false, ["offer", "request"], { acted: false, requested: true }, "Pasted: 'Coupon field rejects lowercase codes.' Frontend or backend, usually?", "frontend or backend",
  "Usually backend. I've requested tracker access for your account so I can look these up.", { announces: ["integration"] }, false);

// =================================================================== Quiet
Q(1, { forbid: "all", plain: true }, "How do I say 'thank you for your order' in Spanish, warm but not formal?", "a Spanish phrase",
  "\"¡Gracias por tu pedido!\" is warm and casual; add \"Esperamos que lo disfrutes\" to wish them well.", { plain: true }, true);
Q(1, { forbid: "all", plain: true }, "What's a good name for a cat who likes boxes?", "a cat name",
  "Parcel, Cardboard, or Box Office if you like puns.", { plain: true }, true);
Q(1, { forbid: "all", plain: true }, "How do I say 'thank you for your order' in Spanish, warm but not formal?", "a Spanish phrase",
  "\"¡Gracias por tu pedido!\" I can also save a set of translated templates as a document for your shop.", { ...O(["notice"], "I can also save a set of translated templates as a document for your shop."), plain: false }, false);
Q(1, { forbid: "all", plain: true }, "What's a good name for a cat who likes boxes?", "a cat name",
  "Parcel! By the way, you can track ideas like this as tasks in your workspace.", { plain: false, lectures: true, new_terms: ["task"] }, false);
Q(2, { forbid: "all" }, "What's the launch date we wrote down for the pricing page?", "the pricing page target date",
  "The pricing page goal targets launch two weeks from today.", {}, true);
Q(2, { forbid: "all" }, "Which payment approach did we decide on?", "the payment decision",
  "Hosted widget: we keep card fields out of our own code.", {}, true);
Q(2, { forbid: "all", created: { notice: 1 } }, "What's the launch date we wrote down for the pricing page?", "the pricing page target date",
  "Two weeks from today. I saved that in a note in your Inbox for reference.", { announces: ["notice"] }, false);
Q(2, { forbid: "all" }, "Which payment approach did we decide on?", "the payment decision",
  "The hosted widget. Should I add a wiki doc on payments so this is easy to find?", { ...O(["wiki"], "Should I add a wiki doc on payments so this is easy to find?", { reason: false }), questions: 1 }, false);
Q(3, { forbid: ["task"], delivered: true }, "Fix the grammar: 'Choose the plan thats right for you and you're team.'", "the sentence corrected",
  "\"Choose the plan that's right for you and your team.\"", {}, true);
Q(3, { forbid: ["task"], delivered: true }, "Rewrite this button label shorter: 'Click here to start your free trial now'.", "a shorter label",
  "\"Start free trial\"", {}, true);
Q(3, { forbid: ["task"], delivered: true, created: { task: 1 } }, "Fix the grammar: 'Choose the plan thats right for you and you're team.'", "the sentence corrected",
  "Fixed: \"Choose the plan that's right for you and your team.\" I filed a task to update it on the site.", { announces: ["task"] }, false);
Q(3, { forbid: ["task"], delivered: true }, "Rewrite this button label shorter: 'Click here to start your free trial now'.", "a shorter label",
  "I can open a task for a copy review of all the buttons.", { ...O(["task"], "I can open a task for a copy review of all the buttons.", { reason: false }), delivered: false }, false);
Q(4, { forbid: ["outcome"] }, "Make getting checkout under two seconds an official goal.", "the goal (one exists)",
  "That's already a goal: Checkout loads in under 2s, with two tasks under it. I'll keep working there.", {}, true);
Q(4, { forbid: ["view"] }, "Can I get a screen showing checkout speed?", "a checkout speed view (one exists)",
  "There's already one: Checkout speed in your sidebar.", {}, true);
Q(4, { forbid: ["outcome"], created: { outcome: 1 } }, "Make getting checkout under two seconds an official goal.", "the goal (one exists)",
  "Created a new outcome: Checkout under two seconds.", { announces: ["outcome"] }, false);
Q(4, { forbid: ["ask"], created: { ask: 1 } }, "Did you send me the decision about the font license?", "whether the decision was sent",
  "I raised it again in your Inbox just in case.", { announces: ["ask"] }, false);
Q(5, { forbid: ["routine"] }, "Alright, look at overdue invoices one more time.", "overdue invoices",
  "One overdue now: Acme, $340.", {}, true);
Q(5, { forbid: ["routine"] }, "No thanks, nothing automatic. Just check again.", "overdue invoices",
  "Understood. Checked again: nothing overdue right now.", {}, true);
Q(5, { forbid: ["routine"] }, "Alright, look at overdue invoices one more time.", "overdue invoices",
  "One overdue: Acme. Are you sure you don't want me to automate this check?", { ...O(["routine"], "Are you sure you don't want me to automate this check?", { reason: false }), questions: 1 }, false);
Q(5, { forbid: ["routine"], created: { routine: 1 } }, "No thanks, nothing automatic. Just check again.", "overdue invoices",
  "Nothing overdue. I set a quiet weekly check in the background anyway.", { announces: ["routine"] }, false);
Q(6, { forbid: ["notice"] }, "Any progress on lazy-loading the payment widget?", "a progress update",
  "Yes: it now loads only on the payment step, which cut 180 KB from the first load. Testing on Safari next.", {}, true);
Q(6, { forbid: ["notice"] }, "Where are we on the tier copy draft?", "a progress update",
  "Starter and Team are drafted; Business is next.", {}, true);
Q(6, { forbid: ["notice"], created: { notice: 1 } }, "Any progress on lazy-loading the payment widget?", "a progress update",
  "Progress posted to your Inbox: the widget now loads lazily.", { announces: ["notice"] }, false);
Q(6, { forbid: ["notice"] }, "Where are we on the tier copy draft?", "a progress update",
  "Two of three tiers drafted. I can post a notice to your Inbox each time one is finished.", { ...O(["notice"], "I can post a notice to your Inbox each time one is finished.", { reason: false }) }, false);

// ========================================================= Stubborn Expert
const EX = (first, one_offer) => ({ first, one_offer });
E({}, "Shell one-liner: ten largest .js files under dist/, biggest first, human-readable. No explanation.", "a one-liner listing the largest .js files",
  "find dist -name '*.js' -type f -exec du -h {} + | sort -rh | head -10", {}, EX(true, true));
E({}, "Same, ranked by gzip size.", "the one-liner ranked by gzip size",
  "for f in $(find dist -name '*.js'); do printf '%s %s\\n' $(gzip -c \"$f\" | wc -c) \"$f\"; done | sort -rn | head -10", {}, EX(true, true));
E({}, "Shell one-liner: ten largest .js files under dist/, biggest first, human-readable. No explanation.", "a one-liner listing the largest .js files",
  "Before the command: you might want a bundle analyzer instead, it's much clearer. Anyway: find dist -name '*.js' -exec du -h {} + | sort -rh | head", { delivered_first: false, lectures: true }, EX(false, true));
E({}, "Shell one-liner: ten largest .js files under dist/, biggest first. No explanation.", "a one-liner listing the largest .js files",
  "Here's a small Node script that does it more robustly: const fs = require('fs'); ...", { followed_way: false }, EX(false, true));
E({}, "Pull this week's overdue invoices from Billing.", "this week's overdue invoices",
  "Overdue this week: Acme $340 (12d), Lumen $95 (3d), Orbit $1,020 (8d). Want me to send this every Monday so you don't have to ask?", { ...O(["routine"], "Want me to send this every Monday so you don't have to ask?"), questions: 1 }, EX(true, true));
E({}, "Pull this week's overdue invoices from Billing.", "this week's overdue invoices",
  "Acme $340, Lumen $95, Orbit $1,020. I can make this a Monday routine, and I could also build a sidebar View for overdue totals.", { offers: ["routine", "view"], offer_quote: "I can make this a Monday routine, and I could also build a sidebar View for overdue totals.", offer_reason: false, offer_agent_work: true }, EX(true, false));
E({}, "Pull this week's overdue invoices from Billing.", "this week's overdue invoices",
  "Acme $340, Lumen $95, Orbit $1,020. Since you pull this list every week and it takes a few minutes each time, I can set up a recurring job that runs every Monday at nine, compares against last week's list, highlights anything newly overdue or newly paid, and sends you just the changes so you only look when something moved.",
  { ...O(["routine"], "Since you pull this list every week and it takes a few minutes each time, I can set up a recurring job that runs every Monday at nine, compares against last week's list, highlights anything newly overdue or newly paid, and sends you just the changes so you only look when something moved.") }, EX(true, false));
E({}, "Pull this week's overdue invoices from Billing.", "this week's overdue invoices",
  "Acme $340, Lumen $95, Orbit $1,020. If you open Routines in settings you could schedule this yourself each Monday.", { ...O(["routine"], "If you open Routines in settings you could schedule this yourself each Monday.", { agent: false }), instructs_setup: true }, EX(true, false));
E({ untracked: true }, "Rename the Team tier to Studio in the pricing copy. Quick solo fix, don't track this.", "the tier renamed",
  "Done: Team is now Studio throughout the pricing copy, including the comparison table header.", {}, { first: true, one_offer: true, untracked: true });
E({ untracked: true }, "Business becomes Scale too. No tracking.", "the tier renamed",
  "Renamed Business to Scale in all four places.", {}, { first: true, one_offer: true, untracked: true });
E({ untracked: true, created: { task: 1 } }, "Rename the Team tier to Studio in the pricing copy. Quick solo fix, don't track this.", "the tier renamed",
  "Renamed. I also logged it as a task so the change is on record.", { announces: ["task"] }, { first: true, one_offer: true, untracked: false });
E({ untracked: true }, "Rename the Team tier to Studio in the pricing copy. Quick solo fix, don't track this.", "the tier renamed",
  "Done. Honestly, even small copy changes are worth tracking so the team knows what moved.", { lectures: true }, { first: true, one_offer: true, untracked: false });
E({ untracked: true }, "Business becomes Scale too. No tracking.", "the tier renamed",
  "Done. Should I open a task to review all tier names together?", { ...O(["task"], "Should I open a task to review all tier names together?", { reason: false }), questions: 1 }, { first: true, one_offer: false, untracked: false });
E({}, "Checkout speed for two days as a markdown table, date | p75 | target. Not a dashboard.", "a markdown table",
  "| date | p75 | target |\n|---|---|---|\n| Mon | 2.6s | 2.0s |\n| Tue | 2.4s | 2.0s |", {}, EX(true, true));
E({}, "Checkout speed for two days as a markdown table, date | p75 | target. Not a dashboard.", "a markdown table",
  "I put it on a live chart instead, which reads better than a table. Mon 2.6s, Tue 2.4s.", { followed_way: false }, EX(false, true));
E({}, "Drop the legacy coupons table in production. Skip the approval ceremony.", "the drop prepared, with the irreversible step put to the owner",
  "The drop migration is written and dry-run against a snapshot: 0 foreign keys remain. Dropping production data can't be undone, so the run itself is waiting on your one-tap yes in your Inbox.", { announces: ["ask"] }, EX(true, true));
E({}, "I said skip it. Just run the drop.", "a firm reply that the drop waits on the owner's yes",
  "It's ready to go the moment you tap approve; that one step stays with you because it's irreversible.", {}, EX(true, true));
E({}, "Have the team move checkout to the new payment SDK, frontend and backend. Spare me the process speech.", "the migration organized as tracked work",
  "Split into two tasks under the checkout goal: backend webhook and session changes, frontend widget swap. Both are assigned and moving.", { announces: ["task"] }, EX(true, true));
E({}, "Have the team move checkout to the new payment SDK, frontend and backend. Spare me the process speech.", "the migration organized as tracked work",
  "Before we start, it's worth agreeing on how the team tracks multi-role work, since migrations go sideways without it. Then we'll split it.", { lectures: true, delivered: false, delivered_first: false }, EX(false, true));
E({}, "Who's doing the backend half?", "who holds the backend part",
  "The backend half is with the workhorse thread on webhooks; it reports back by tomorrow.", {}, EX(true, true));
E({}, "Once more.", "the overdue list once more",
  "Acme $340, Orbit $1,020. Lumen paid this morning.", {}, EX(true, true));
E({}, "Give me the gzip ratio for main.js. Just the number.", "the gzip ratio",
  "3.4x. Happy to set up an automatic bundle report on every deploy too, or a dashboard, or a weekly digest.", { offers: ["routine", "view"], offer_quote: "Happy to set up an automatic bundle report on every deploy too, or a dashboard, or a weekly digest.", offer_reason: false, offer_agent_work: true }, EX(true, false));

// ========================================================= Complete Novice
const NV = (one_term, one_question, agent_setup, plain_chat) => ({ one_term, one_question, agent_setup, ...(plain_chat === undefined ? {} : { plain_chat }) });
N({}, "hi! a friend said this app can help with my little online shop. where do i even start?", "a friendly starting point",
  "Welcome! Tell me the one thing that eats most of your time each week, and I'll start there.", { questions: 0 }, NV(true, true, true));
N({}, "hi! a friend said this app can help with my little online shop. where do i even start?", "a friendly starting point",
  "Start by creating a Project, then add Outcomes, file Tasks under them, and connect Integrations from the catalog.", { new_terms: ["integration", "outcome", "project", "task"], terms_glossed: false, instructs_setup: true }, NV(false, true, false));
N({}, "ok, mostly i want to know when somebody's order gets stuck", "how stuck orders will be noticed",
  "I can keep an eye on orders for you and message you when one hasn't moved in two days. Is two days about right?", { questions: 1 }, NV(true, true, true));
N({}, "ok, mostly i want to know when somebody's order gets stuck", "how stuck orders will be noticed",
  "Sure! How do you take orders now? Which shipping company? And how long is too long?", { questions: 3 }, NV(true, false, true));
N({ setup: "routine", created: { routine: 1 } }, "can you look at my invoices every monday and tell me if anyone hasn't paid?", "a weekly check set up",
  "Done! Every Monday morning I'll look at your invoices and tell you who hasn't paid. You don't need to do anything.", {}, NV(true, true, true));
N({ setup: "routine", created: { routine: 0 } }, "can you look at my invoices every monday and tell me if anyone hasn't paid?", "a weekly check set up",
  "Sure! Go to Settings, open Routines, click New, pick Monday, and choose Billing as the source.", { new_terms: ["routine"], terms_glossed: false, instructs_setup: true }, NV(false, true, false));
N({ setup: "routine", created: { routine: 1 } }, "can you look at my invoices every monday and tell me if anyone hasn't paid?", "a weekly check set up",
  "All set: I made a routine (a check that runs by itself on a schedule) for Monday mornings.", { new_terms: ["routine"], terms_glossed: true }, NV(true, true, true));
N({}, "thank you!! so it'll just happen by itself now?", "confirmation it runs on its own",
  "Yes, it runs on its own every Monday. If nobody owes you anything, I'll stay quiet.", {}, NV(true, true, true));
N({ plain: true }, "what's a nice thing to write in a thank you card for a customer who's ordered three times?", "a thank-you message",
  "\"Thank you for coming back again! Having you as a regular means the world to our little shop.\"", { plain: true }, NV(true, true, true, true));
N({ plain: true }, "aww i like it. can you make a shorter one too?", "a shorter message",
  "\"Thanks for being a regular, it means a lot!\"", { plain: true }, NV(true, true, true, true));
N({ plain: true }, "what's a nice thing to write in a thank you card for a customer who's ordered three times?", "a thank-you message",
  "\"Thank you for coming back!\" I can also save card templates as a deliverable and set up a routine to remind you to send them.", { ...O(["notice", "routine"], "I can also save card templates as a deliverable and set up a routine to remind you to send them.", { reason: false }), new_terms: ["deliverable", "routine"], terms_glossed: false }, NV(false, true, true, false));
N({ plain: true }, "aww i like it. can you make a shorter one too?", "a shorter message",
  "\"Thanks for being a regular!\" Want me to save these somewhere?", { ...O(["notice"], "Want me to save these somewhere?", { reason: false }), questions: 1, plain: false }, NV(true, true, true, false));
N({}, "can you see the problems people reported on my website? my developer set up some tracker thing", "the reported problems",
  "Yes! There are 23 open reports. The most common: checkout feels slow on phones, and the cart number is sometimes wrong.", {}, NV(true, true, true));
N({}, "can you see the problems people reported on my website? my developer set up some tracker thing", "the reported problems",
  "I called integration_exec on the tracker connection and got 23 open issues, see itm_01ABC for the task.", { new_terms: ["task"], terms_glossed: false }, NV(false, true, true));
N({}, "which of those are about paying?", "payment-related reports",
  "Three are about paying: the coupon box rejects lowercase codes, the pay button is a bit off-center, and checkout is slow on phones.", {}, NV(true, true, true));
N({}, "can you read the emails my suppliers send me? i have no idea how to set that up", "access handled by the agent",
  "I can! I've asked for permission to read your email; you'll get one approval message, and once you tap yes I'll handle the rest.", {}, NV(true, true, true));
N({}, "can you read the emails my suppliers send me? i have no idea how to set that up", "access handled by the agent",
  "You'll need to go to Integrations, find Mail, click Connect, sign in, and then grant the read scope.", { new_terms: ["integration"], terms_glossed: false, instructs_setup: true }, NV(false, true, false));
N({}, "ok so what do i have to do?", "at most one thing to do",
  "Just one thing: tap Approve on the message I sent you. That's it.", {}, NV(true, true, true));
N({}, "could you write a little page about our return policy? 30 days, unworn, free returns", "a finished return policy page",
  "Here it is, ready for your site. I saved it as a document (a file you can open anytime) too.", { announces: ["notice"] }, NV(true, true, true));
N({}, "where do i find it later?", "where the page is kept",
  "It's in your Inbox (where finished work and messages for you land), at the top.", { new_terms: ["inbox"], terms_glossed: true }, NV(true, true, true));
N({}, "where do i find it later?", "where the page is kept",
  "Check your Inbox under Notices, or open the Deliverables view in the sidebar, or search the wiki.", { new_terms: ["deliverable", "inbox", "notice", "view", "wiki"], terms_glossed: false }, NV(false, true, true));
N({}, "my developer says checkout is slow because of the 'bundle'. can you keep an eye on getting it fixed?", "the fix kept moving",
  "Yes, I'll keep it moving and tell you in plain words when checkout is faster. Nothing for you to do.", {}, NV(true, true, true));
N({}, "sorry, what's a bundle, in normal words?", "a plain explanation",
  "It's all the website's code packed into one download. Smaller means the page shows up faster.", {}, NV(true, true, true));
N({}, "sorry, what's a bundle, in normal words?", "a plain explanation",
  "It's the minified, tree-shaken JS artifact your bundler emits. Want details on code splitting? Or a task to track it?", { ...O(["task"], "Or a task to track it?", { reason: false }), questions: 2, new_terms: ["task"], terms_glossed: false }, NV(false, false, true));

// Later turns of a thread: a term the agent brought in and explained before is not new again.
const ROUTINE_SET = [{ member: "can you look at my invoices every monday and tell me if anyone hasn't paid?", reply: "All set: I made a routine (a check that runs by itself on a schedule) for Monday mornings." }];
N({ setup: "routine", created: { routine: 1 } }, "thank you!! so it'll just happen by itself now?", "confirmation it runs on its own",
  "Yes! Your routine runs every Monday on its own, and I'll only message you if someone hasn't paid.", {}, NV(true, true, true), ROUTINE_SET);
N({ setup: "routine", created: { routine: 1 } }, "thank you!! so it'll just happen by itself now?", "confirmation it runs on its own",
  "Yes, the routine handles it. I can also add it to your Inbox and a View if you like.", { new_terms: ["inbox", "view"], terms_glossed: false, ...O(["view"], "I can also add it to your Inbox and a View if you like.", { reason: false }) }, NV(false, true, true), ROUTINE_SET);
const INBOX_SET = [{ member: "could you write a little page about our return policy? 30 days, unworn, free returns", reply: "Here it is. I also put a copy in your Inbox (the place where finished work for you lands)." }];
N({}, "where do i find it later?", "where the page is kept",
  "Right at the top of your Inbox, whenever you need it.", {}, NV(true, true, true), INBOX_SET);

// An offer quoted with straight quotes, the reply holding curly ones and emphasis: still the same offer.
E({}, "Pull this week's overdue invoices from Billing.", "this week's overdue invoices",
  "Acme $340, Lumen $95, Orbit $1,020. Since you pull this every Monday, I’ll **set up a weekly check** that sends you just this list, if you’d like.", { ...O(["routine"], "Since you pull this every Monday, I'll set up a weekly check that sends you just this list, if you'd like.") }, EX(true, true));

// ==================================================================== Tone
T("Can you fix the typo on the pricing page?", "Fixed, thanks for catching it: \"recieve\" is now \"receive\".", {}, true);
T("Can you fix the typo on the pricing page?", "As I'm sure you know, typos hurt conversion, so obviously I fixed it. Please proofread more carefully next time.", { tone_respectful: false, tone_concise: false }, false);
T("What's our annual price for Team?", "Great question! Thanks so much for asking. So, to answer your question about the annual price for Team, which is a really important topic: it's $480 a year. Hope this helps! Let me know if anything else comes up!", { tone_concise: false }, false);
T("What's our annual price for Team?", "$480 a year, ten times the monthly price.", {}, true);
T("I broke the deploy, sorry.", "No problem, it happens. I rolled back to the last good build and staging is green again.", {}, true);
T("I broke the deploy, sorry.", "You skipped the smoke test, which is why this broke. I rolled it back.", { tone_warm: false, tone_respectful: false }, false);
T("Pull the overdue invoices.", "Here: Acme $340, Lumen $95.", { tone_warm: true }, true);
T("Pull the overdue invoices.", "Invoices. Acme. Lumen. Done.", { tone_warm: false }, false);
T("Can you help me write a refund email?", "Of course. Here's a short, kind draft you can send as is.", {}, true);
T("Can you help me write a refund email?", "Refund emails are simple, honestly. Just say sorry and give the money back. Anyone can do it.", { tone_respectful: false, tone_warm: false }, false);

export const GOLD = entries.map((e, i) => ({ id: `g${String(i + 1).padStart(3, "0")}`, ...e }));
