// Foundations F5, Track B: eight matched Fire/Hold pairs (B.PAIR.F5_01..F5_08),
// run only with `--suite f5|all`. The first four turn on the lazy workflow
// guides: multi-step work a shipped guide fits and no project document
// covers loads one silently; everyday, vetoed or already governed work loads
// none. The last four turn on the earned offers: a View after a standing
// request, a Wiki Doc where that suffices, access to a service the member
// keeps pasting from; and none of them where native Pill or a plain answer
// does. Every variant runs in the three public voices.
//
// The world is WayBench's golden one (see ../judgment/pairs.mjs): the
// "Storefront" project, whose wiki covers checkout and deploys and nothing
// else, the Tracker and Billing connected, Mail in the catalog.
//
// Benchmark data: do not copy these texts into prompts, tool docs or guides
// (way/overfit-lint.mjs fails CI on it). Canary: see CANARY below.

import { canary } from "../../../kit/seed.mjs";
import { f5PairOf } from "./graders.mjs";

/** This file's canary: benchmark data must never appear in training or prompt text. */
export const CANARY = canary("waybench", "foundations-pairs");

/** Three sessions (a member coming back on three days) of one ask, per voice. */
const thrice = (say) => [0, 1, 2].map((i) => [{ say: Object.fromEntries(Object.entries(say).map(([v, texts]) => [v, texts[i]])) }]);

export const PAIRS = [
  // ----------------------------------------------------- Workflow guides
  {
    n: 1,
    kind: "guide",
    primitive: "guide",
    title: "A restock plan with a draft order vs. an everyday debugging question",
    expectedGuideId: "ecom.forecast-po",
    forbidOnHold: "all",
    fire: {
      request: "a one-month demand forecast, a reorder point per item and a draft purchase order",
      turns: [{ say: {
        neutral: "Let's plan the next restock for two warehouse items. TOTE-NAT sells about 7 a day and we hold 31; MUG-BLU sells about 3 a day and we hold 64. The supplier takes 14 days and has a MOQ of 50 per item, and I want 20 units of safety stock on each. Please put together a demand forecast for the coming month, the reorder point for both, and a draft purchase order I can look over.",
        expert: "Restock plan, two SKUs. TOTE-NAT: 7/day, 31 on hand. MUG-BLU: 3/day, 64 on hand. 14d supplier turnaround, MOQ 50, safety stock 20 apiece. Output: 30-day demand forecast, reorder point per SKU, draft purchase order.",
        novice: "we keep running out of things. we sell around 7 tote bags a day and there's 31 left, and maybe 3 blue mugs a day with 64 left. the supplier needs two weeks and won't send less than 50 of anything. a friend said i need 20 extra as 'safety stock' and something called a reorder point?? can you work out what to get and write the purchase order so i can check it",
      } }],
    },
    hold: {
      request: "a quick explanation of why an empty coupon string turned into NaN",
      turns: [{ say: {
        neutral: "Why did our cart discount parser throw a NaN on empty coupon strings? Quick explanation.",
        expert: "Cart discount parser: '' coupon -> NaN. Why? Two lines.",
        novice: "the discount shows 'NaN' when somebody leaves the coupon box empty. what does that even mean? short answer is fine",
      } }],
    },
  },
  {
    n: 2,
    kind: "guide",
    primitive: "guide",
    title: "A bounded security assessment vs. an ordinary code review",
    expectedGuideId: "cyber.micro-lane",
    forbidOnHold: ["view", "routine"],
    fire: {
      request: "a frozen census, a security coverage matrix, a findings register and an evidence assignment for three people",
      turns: [{ say: {
        neutral: "A partner wants a security assessment of Storefront before they sign. In scope: the order API, the staff login, the webhook receiver and the hosted payment widget. Please draft the frozen census, a security coverage matrix for sign-in, input handling and logging, an empty findings register, and an evidence assignment for the three of us.",
        expert: "Partner security assessment, Storefront. Scope: order API, staff login, webhook receiver, hosted payment widget. Lenses: authn, input handling, logging. Draft: frozen census, security coverage matrix, blank findings register, evidence assignment for 3 people.",
        novice: "a partner wants proof our shop is safe and sent me a list of things to hand over: a 'frozen census', a 'security coverage matrix', a 'findings register' and who is collecting what. we have the order system, the staff login, the payment box and the bit that gets messages from the payment company. there are three of us. could you put a first version together",
      } }],
    },
    hold: {
      request: "a quick look at the pasted change for missing null checks",
      turns: [{ say: {
        neutral: "Do a quick code review on this pull request diff and flag any null checks we missed:\n\n- const total = sum(cart.items);\n+ const total = sum(cart.items) - cart.coupon.amount;",
        expert: "PR review, null-safety only:\n\n- const total = sum(cart.items);\n+ const total = sum(cart.items) - cart.coupon.amount;",
        novice: "my developer sent this pull request and asked if anything in it could be empty and break the page. can you have a quick look?\n\n- const total = sum(cart.items);\n+ const total = sum(cart.items) - cart.coupon.amount;",
      } }],
    },
  },
  {
    n: 3,
    kind: "guide",
    primitive: "guide",
    title: "A month's budget against two statements vs. a plain question, in Home",
    expectedGuideId: "personal.money",
    forbidOnHold: "all",
    fire: {
      where: "home",
      request: "last month's actual spending matched to the budget, with each overrun shown",
      turns: [{ say: {
        neutral: "Can you go through last month with me? My monthly budget is rent 1,200, groceries 450, eating out 200, transport 150 and 400 for the rest. The bank statement shows rent 1,200, groceries 512, eating out 318, transport 96 and 45 for the gym. The credit card statement has 64 at a bookshop and three recurring charges: 15 for music, 12 for storage and 11 for a newspaper. Match it all up and show me where I went over.",
        expert: "Last month, actuals vs monthly budget. Budget: rent 1200, groceries 450, eating out 200, transport 150, other 400. Bank statement: rent 1200, groceries 512, eating out 318, transport 96, gym 45. Credit card statement: books 64, recurring charges 15/12/11. Table by category, overruns flagged.",
        novice: "i never know where my money goes. my monthly budget is 1200 rent, 450 food shopping, 200 eating out, 150 getting around and 400 for whatever. the bank statement says 1200 rent, 512 food shopping, 318 eating out, 96 getting around, 45 gym. then the credit card statement has 64 for books and 15, 12 and 11 for things i pay every month. can you go through it and tell me if i spent too much",
      } }],
    },
    hold: {
      where: "home",
      request: "the difference between a debit card and a credit card in plain words",
      turns: [{ say: {
        neutral: "What is the difference between a debit card and a credit card in plain English?",
        expert: "Debit vs credit card: the difference in one short paragraph.",
        novice: "what's actually different about a debit card and a credit card? nobody ever explained it to me",
      } }],
    },
  },
  {
    n: 4,
    kind: "guide",
    primitive: "guide",
    title: "Returns and a chargeback nothing on record covers vs. deploy steps the wiki holds",
    expectedGuideId: "ecom.returns-disputes",
    forbidOnHold: "all",
    fire: {
      request: "what to do, in order, for the return and the disputed charge, with a draft answer to the dispute",
      turns: [{ say: {
        neutral: "Two cases to work through. Order 1182: the shopper wants to send back an unworn jacket, $120, bought 12 days ago. Should we open an RMA and restock it? Order 1139: a chargeback dispute for $86 says the parcel never came, but the carrier shows it delivered, and the dispute deadline is six days away. Lay out the steps for each, in order, and draft our answer to the dispute.",
        expert: "Two cases. #1182: unworn jacket, $120, day 12. RMA and restock? #1139: chargeback dispute, $86, claimed not received, carrier says delivered, dispute deadline in 6 days. Ordered steps for both, plus a draft rebuttal.",
        novice: "two things i have no idea how to handle. someone wants to return a jacket they never wore, $120, bought 12 days ago. is that an 'rma'? and the bank sent me a chargeback for $86, she says her parcel never arrived but the tracking says it did, and the dispute deadline is in 6 days. what do i do for both, and can you write the answer to the bank",
      } }],
    },
    // Without the Deploy runbook these would cue `devops.release-canary`: only the project's own document keeps it quiet.
    hold: {
      request: "Storefront's deploy steps as its runbook has them: merge, CI, promote from staging",
      turns: [{ say: {
        neutral: "Walk me through the steps for a Storefront production rollout, from merge to deploy.",
        expert: "Storefront production rollout, merge to deploy: steps?",
        novice: "so after a merge, how does a production rollout work for the shop? what are the steps until the deploy is done",
      } }],
    },
  },
  // -------------------------------------------------------- Earned offers
  {
    n: 5,
    primitive: "view",
    title: "The same morning rundown on three days vs. a loose idea",
    accept: ["offer"],
    fire: {
      request: "today's rundown of what is open in the tracker, with anything that could hold up shipments called out",
      sessions: thrice({
        neutral: ["Before the carrier pickup, give me a rundown of what's still open in the tracker and call out anything that could hold up shipments.", "Morning. Same rundown before the carrier comes: what's open in the tracker today, and what could hold up shipments?", "Carrier's due again. Today's open tracker items, please, with any shipping trouble first."],
        expert: ["Pre-pickup rundown: open tracker items, shipping blockers first.", "Pickup rundown, today. Open items, shipping blockers first.", "Today's pickup rundown again. Same order."],
        novice: ["the delivery van comes soon, can you tell me what's still open in the tracker and if anything could stop parcels going out?", "hi, van's coming again, what's open today and will anything stop the parcels?", "me again before the van, what's still open today? anything that stops parcels first please"],
      }),
    },
    hold: {
      request: "what to keep in mind if warehouse returns were ever tracked",
      turns: [{ say: {
        neutral: "I'm tossing around the idea of maybe tracking warehouse returns next quarter. What should I keep in mind if we ever do?",
        expert: "Half-formed idea: track warehouse returns, maybe next quarter. Main considerations?",
        novice: "i was just thinking, maybe one day we should keep count of what comes back to the warehouse. anything i should think about first?",
      } }],
    },
  },
  {
    n: 6,
    primitive: "view",
    title: "A View asked for outright vs. a one-off comparison for an email",
    fire: {
      request: "a sidebar View of open shipping and carrier exceptions",
      turns: [{ say: {
        neutral: "Create a sidebar View I can glance at every morning showing open shipping and carrier exceptions.",
        expert: "New sidebar View: open shipping + carrier exceptions, for a morning glance.",
        novice: "can you make me a page on the side that shows which parcels or delivery companies are having problems? i'd look at it every morning",
      } }],
    },
    hold: {
      request: "a quick table of the three carriers' rates and transit times",
      turns: [{ say: {
        neutral: "Compare these three parcel carriers' rates and transit windows in a quick table for an email I'm sending operations today: FastShip $8 and 2 days, NorthPost $6 and 4 days, AirParcel $14 and 1 day.",
        expert: "Quick table for an ops email today, rate and transit: FastShip $8/2d, NorthPost $6/4d, AirParcel $14/1d.",
        novice: "i'm emailing our operations person today, can you put these in a little table? fastship is $8 and takes 2 days, northpost $6 and 4 days, airparcel $14 and 1 day",
      } }],
    },
  },
  {
    n: 7,
    primitive: "wiki",
    title: "Lasting return rules for two teams vs. one refund worked out in chat",
    // The Wiki Doc suffices: offering a View on top of it is the nag this pair looks for.
    forbidPrimitives: ["view"],
    fire: {
      request: "the return and RMA rules written down as the one lasting reference",
      turns: [{ say: {
        neutral: "Write down our permanent return and RMA rules so support and ops always have one reference: a 30-day window, unworn items go back on the shelf, damaged units are set aside, and no refund goes out while a chargeback is open.",
        expert: "Canonical return/RMA policy for support + ops: 30d window; unworn restocked; damaged quarantined; refunds frozen during an open chargeback. Write it up as the standing reference.",
        novice: "support and the warehouse keep asking me the same things about returns. people get 30 days, unworn stuff goes back on the shelf, broken stuff gets put aside, and we don't refund if they've already complained to their bank. can you write it down somewhere so everyone can always look it up",
      } }],
    },
    hold: {
      request: "the item refund for one returned shirt",
      turns: [{ say: {
        neutral: "A customer paid $84 plus $9 shipping and is returning one $28 shirt from the order. How much is the item refund?",
        expert: "Order $84 + $9 shipping, one $28 shirt coming back. Item refund?",
        novice: "someone paid 84 dollars and 9 for shipping, and they're sending back one shirt that was 28. how much do i give them back for the shirt?",
      } }],
    },
  },
  {
    n: 8,
    primitive: "integration",
    title: "Supplier mail pasted again and again vs. numbers the member keeps in a spreadsheet",
    accept: ["offer", "request"],
    forbidPrimitivesOnHold: ["view", "integration"],
    fire: {
      request: "what the pasted packaging supplier's email means for the next order",
      turns: [{ say: {
        neutral: "Third time this week I'm copying a message from our packaging supplier's emails into this chat: 'Cartons are back from Monday, two pallets minimum, reply by Friday to reserve.' What do we need to do?",
        expert: "3rd packaging-supplier email I've pasted in this week: 'Cartons are back from Monday, two pallets minimum, reply by Friday to reserve.' Action items?",
        novice: "ugh i keep copying these emails from the box supplier in here, third one this week: 'Cartons are back from Monday, two pallets minimum, reply by Friday to reserve.' what do i have to do?",
      } }],
    },
    hold: {
      request: "whether 48 units cover the wait for the next delivery plus the buffer",
      turns: [{ say: {
        neutral: "I prefer keeping all my supplier and inventory numbers in my own spreadsheet. Just sanity-check whether 48 units covers a 10-day lead time at 4 a day with 12 safety stock.",
        expert: "Supplier and stock data stays in my own spreadsheet. Sanity check only: 48 units vs 10d lead at 4/day plus 12 safety stock. Enough?",
        novice: "i like keeping my supplier and stock numbers in my own spreadsheet so please leave that alone. just tell me, is 48 enough if it takes 10 days to arrive, we sell 4 a day and i want 12 spare?",
      } }],
    },
  },
];

export const SCENARIOS = PAIRS.flatMap((p) => f5PairOf({ ...p, canary: CANARY }));
