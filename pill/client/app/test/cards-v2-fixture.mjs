// The stand-in cards the second design's pictures draw (`architecture/pill-link-cards/design-v2`): the first templates'
// own data, unchanged, to show a card already sent takes the new design; and cards composed of blocks. All made up.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BRIDGE, DAY, HERO, POLICY, id, now, pub, view } from "./cards-fixture.mjs";

/** What a stand-in hub says beside its cards for them to be drawn in the second design (`cardsData.ts`). */
export const V2 = ["cards_ux_v2"];

const here = dirname(fileURLToPath(import.meta.url));
const file = (p) => readFileSync(resolve(here, p));

/** A walk that looks like a market's, the same each run, from `from` to `to`. */
export function walk(n, from, to, rough, seed, step) {
  let s = seed;
  const r = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 2;
  const raw = [0];
  for (let i = 1; i < n; i++) raw.push(raw[i - 1] * 0.94 + r() * rough);
  const drift = raw.at(-1);
  return raw.map((v, i) => [now - (n - 1 - i) * step, +(from + ((to - from) * i) / (n - 1) + v - (drift * i) / (n - 1)).toFixed(2)]);
}
const H = 3_600_000;
const card = (n, title, template, data, more = {}, subtitle = "", summary = "") => ({ card: view(n, "structured", template, title, more), content: { kind: "structured", template, title, subtitle, summary, data } });

/** The mini-app's page as the hub would hand it over: its policy, its bridge, Pill's card kit, then the agent's own few lines. */
export function savings() {
  const kit = file("../dist-kit/kit.js").toString().replace(/<\/script/gi, "<\\/script");
  const css = file("../src/cards2/kit/kit.css").toString();
  const font = `@font-face{font-family:"Instrument Sans";src:url(data:font/woff2;base64,${file("../public/fonts/InstrumentSans-latin.woff2").toString("base64")}) format("woff2");font-weight:400 700}`;
  return `<!doctype html><html><head>${POLICY}${BRIDGE}<style>${font}${css}</style><script>${kit}</script></head><body class="stack">
<div><pill-figure id="end" currency="AED" value="0"></pill-figure></div>
<div class="key"><span><i style="--k:var(--blue)"></i>Paid in <b class="num" id="in"></b></span><span><i style="--k:var(--teal)"></i>Growth <b class="num" id="up"></b></span></div>
<pill-chart id="c" height="132"></pill-chart>
<pill-tabs id="y" options="5 years,10 years,20 years" value="1"></pill-tabs>
<label><span class="row"><span class="soft">Each month</span><output id="mo"></output></span><input id="m" type="range" min="500" max="10000" step="250" value="3000"></label>
<label><span class="row"><span class="soft">Yearly return</span><output id="ro"></output></span><input id="r" type="range" min="0" max="12" step="0.5" value="6"></label>
<script>
var $=function(i){return document.getElementById(i)},f=function(n){return Math.round(n).toLocaleString('en-US')};
function draw(){var years=[5,10,20][$('y').value],m=+$('m').value,r=+$('r').value/100/12,paid=[],grown=[],names=[],v=0;
for(var i=0;i<=years*12;i++){if(i){v=v*(1+r)+m}if(i%(years/5*3)===0){paid.push(i*m);grown.push(Math.max(0,v-i*m));names.push(String(2026+Math.floor(i/12)))}}
$('c').series=[{name:'Paid in',values:paid,hue:'blue'},{name:'Growth',values:grown,hue:'teal'}];$('c').labels=names;
$('end').value=Math.round(v);$('in').textContent=f(years*12*m);$('up').textContent=f(v-years*12*m);$('mo').textContent='AED '+f(m);$('ro').textContent=(+$('r').value).toFixed(1)+'%'}
document.addEventListener('input',draw);document.addEventListener('change',draw);draw();
</script></body></html>`;
}

export function cardsV2(project = null, thread = "thr_stand_in") {
  const made = (c) => ({ ...c, card: { ...c.card, project: c.card.project ?? project, thread } });
  return [
    card(1, "ENBD", "price", { value: 22.85, currency: "AED", decimals: 2, range: "1M", series: { "1D": { points: walk(64, 22.5, 22.85, 0.09, 11, 420_000), prev: 22.5 }, "1W": { points: walk(60, 22.1, 22.85, 0.13, 23, 2.8 * H), prev: 22.14 }, "1M": { points: walk(66, 21.2, 22.85, 0.24, 5, 11 * H) }, "1Y": { points: walk(120, 17.5, 22.85, 0.5, 91, 73 * H) }, "5Y": { points: walk(160, 11.2, 22.85, 0.9, 37, 274 * H) } }, rows: [{ label: "Market cap", value: "AED 144.3B" }, { label: "P/E", value: "6.8" }, { label: "Dividend", value: "4.4%" }] }, pub(1, 6, { password: true, project }), "Dubai Financial Market"),
    card(2, "Weight", "stat", { value: 81.4, unit: "kg", decimals: 1, change: -2.1, change_note: "past 30 days", good: "down", goal: 78, points: walk(30, 83.1, 81.4, 0.24, 17, DAY), stats: [{ label: "Lowest", value: "81.2" }, { label: "Highest", value: "83.4" }, { label: "To goal", value: "3.4" }] }),
    card(3, "Store this week", "blocks", { blocks: [{ type: "metrics", items: [{ label: "Revenue", value: 48210, currency: "AED", delta: 12.4, good: "up", points: [5200, 6100, 5900, 6800, 7400, 8100, 8710] }, { label: "Orders", value: 318, delta: 8.1, good: "up", points: [38, 41, 40, 44, 47, 53, 55] }, { label: "Average basket", value: 151.6, currency: "AED", decimals: 1, delta: 3.9, good: "up", points: [137, 149, 147, 154, 157, 153, 158] }, { label: "Refunds", value: 1.9, unit: "%", decimals: 1, delta: -0.6, good: "down", points: [2.8, 2.6, 2.7, 2.2, 2.4, 2.0, 1.9] }] }] }),
    card(4, "Flats in Dubai Marina", "compare", { best_by: "Rent", best_label: "Best value", options: [{ name: "Marina Gate 2", values: { Rent: "AED 9,500", Size: "84 m²", Commute: "18 min", Floor: "31" } }, { name: "Silverene B", values: { Rent: "AED 8,200", Size: "78 m²", Commute: "22 min", Floor: "12" }, note: "Pool view, free from 1 January" }, { name: "Bay Central", values: { Rent: "AED 8,900", Size: "80 m²", Commute: "15 min", Floor: "24" } }] }),
    card(5, "December spend", "breakdown", { kind: "donut", currency: "AED", decimals: 0, total_label: "So far", items: [{ label: "Rent", value: 9500 }, { label: "Groceries", value: 2140 }, { label: "Dining", value: 1385 }, { label: "Transport", value: 910 }, { label: "Other", value: 640 }] }, pub(5, 2, { project })),
    card(6, "Visa renewal", "timeline", { events: [{ when: "2 Dec", text: "Medical test", state: "done" }, { when: "6 Dec", text: "Emirates ID biometrics", state: "done" }, { when: "Today", text: "Application in review", state: "now", note: "3 to 5 working days" }, { when: "~18 Dec", text: "Visa stamped" }, { when: "~20 Dec", text: "Emirates ID couriered" }] }),
    card(7, "Groceries for Friday", "list", { items: [{ text: "Labneh", done: true }, { text: "Za'atar bread", done: true, value: "AED 9" }, { text: "Medjool dates", value: "AED 32" }, { text: "Cucumbers", note: "Small Persian ones" }, { text: "Halloumi" }, { text: "Mint" }, { text: "Pomegranate" }] }),
    card(8, "EK 003", "blocks", { blocks: [{ type: "route", from: { code: "DXB", name: "Dubai", time: "14:20", note: "Terminal 3" }, to: { code: "LHR", name: "London", time: "18:35", note: "Terminal 3" }, done: 0.62, via: "2h 51m left" }, { type: "facts", items: [{ label: "Seat", value: "14A" }, { label: "Bag belt", value: "7" }, { label: "Arrives", value: "12 min early", tone: "up" }] }] }, {}, "On time"),
    card(9, "Where for Thursday's team lunch?", "blocks", { blocks: [{ type: "choice", action: "vote", picked: "tresind", options: [{ id: "zuma", label: "Zuma", votes: 4 }, { id: "tresind", label: "Trèsind", votes: 3 }, { id: "bait", label: "Bait Maryam", votes: 2 }] }] }, {}, "Closes Wednesday 18:00"),
    { card: view(10, "interactive_html", null, "Savings plan"), content: { kind: "interactive_html", title: "Savings plan", caption: "", subcaption: "", summary: "", page: savings() } },
    card(11, "Cloud costs", "breakdown", { kind: "bar", currency: "USD", decimals: 0, total_label: "November", items: [{ label: "Compute", value: 1840 }, { label: "Database", value: 1120 }, { label: "Bandwidth", value: 610 }, { label: "Storage", value: 430 }, { label: "Logs", value: 260 }, { label: "Other", value: 145 }] }),
    card(12, "Brent crude", "price", { value: 71.38, currency: "USD", decimals: 2, range: "1W", series: { "1D": { points: walk(64, 72.1, 71.38, 0.2, 7, 420_000), prev: 72.1 }, "1W": { points: walk(60, 74.2, 71.38, 0.35, 41, 2.8 * H), prev: 74.2 }, "1M": { points: walk(66, 73.0, 71.38, 0.7, 13, 11 * H) } } }),
    { card: view(13, "preview", "accounting", "Q4 P&L, draft"), content: { kind: "preview", preview: "accounting", title: "Q4 P&L, draft", description: "AED, unaudited", table: { columns: ["", "Oct", "Nov", "Dec"], rows: [["Revenue", 128400, 131950, 142300], ["Cost of sales", -51200, -52780, -55010], ["Gross profit", 77200, 79170, 87290], ["Operating costs", -40310, -41120, -44800], ["Net", 36890, 38050, 42490]], total: 5 } } },
    { card: view(14, "preview", "image", "Landing hero, v3", pub(14, 7, { project })), content: { kind: "preview", preview: "image", title: "Landing hero, v3", description: "", picture: HERO, media_type: "image/svg+xml", size: 2140, source: null } },
  ].map(made);
}

/** A made-up page a website's preview shows. */
const SITE = `<!doctype html><html><head>${POLICY}${BRIDGE}<meta name="color-scheme" content="light dark"><style>body{margin:0;font:15px/22px system-ui;padding:24px 20px 28px;color:light-dark(#16160f,#f4f4f1)}h1{font-size:26px;line-height:30px;margin:0 0 8px}p{margin:0 0 14px;color:light-dark(#5a5c54,#9fa197)}span{display:inline-block;padding:9px 16px;border-radius:99px;background:light-dark(#16160f,#f4f4f1);color:light-dark(#fff,#16160f);font-weight:600}</style></head><body><h1>Lamps made to be mended</h1><p>Every part comes apart by hand, and every part can be ordered.</p><span>See the range</span></body></html>`;
const steady = (n, f) => Array.from({ length: n }, (_, i) => [now - (n - 1 - i) * DAY, f(i)]);
/** A point a day, each at midnight by this device's clock, the last today's. */
const midnights = (values) => values.map((v, i) => [new Date(new Date(now).getFullYear(), new Date(now).getMonth(), new Date(now).getDate() - (values.length - 1 - i)).getTime(), v]);
const LONG = "Pneumonoultramicroscopicsilicovolcanoconiosis";

/**
 * The rest of what a card may be (design-v2 §7, "To picture in V1"): the previews the first set has not, a plot of bars,
 * and every state. `stuck` and `released` go to the stand-in beside them (`cardsData.ts`), `gone` to the feed's message.
 */
export function statesV2(project = null, thread = "thr_stand_in") {
  const made = (c) => ({ ...c, card: { ...c.card, project: c.card.project ?? project, thread } });
  const words = (n, title, more) => card(n, title, "stat", { value: 48210, currency: "AED", decimals: 0, change: 12.4, change_note: "this week", good: "up", points: [38, 41, 40, 44, 47, 53, 55] }, more);
  const cards = [
    card(21, "Steps", "blocks", { blocks: [{ type: "trend", value: 9120, unit: "steps", good: "up", chart: "bars", goal: 8000, goal_label: "Daily goal", note: "today", points: steady(14, (i) => [6200, 7400, 8100, 5300, 9800, 11200, 4300, 7900, 8800, 9100, 6700, 10400, 8300, 9120][i]) }] }),
    card(22, "Net cash", "blocks", { blocks: [{ type: "trend", value: -4200, currency: "USD", good: "up", chart: "bars", note: "December", points: [5200, 3100, -1800, 2600, -6100, 4400, 7300, -900, 2100, 3600, 1200, -4200] }] }),
    { card: view(23, "preview", "website", "Lamp shop, first draft", pub(23, 7, { project })), content: { kind: "preview", preview: "website", title: "Lamp shop, first draft", description: "", page: SITE, media_type: "text/html", size: 1840, source: null } },
    { card: view(24, "preview", "video", "Launch film, cut 4"), content: { kind: "preview", preview: "video", title: "Launch film, cut 4", description: "46 seconds, with sound", media_type: "video/mp4", size: 48_400_000, source: { kind: "attachment", attachment: "att_01JDPC30000000000000000024" } } },
    { card: view(25, "preview", "deliverable", "Lease summary"), content: { kind: "preview", preview: "deliverable", title: "Lease summary", description: "Three options, one page each", media_type: "application/pdf", size: 212_000, source: { kind: "deliverable", deliverable: "del_01JDPC30000000000000000025" } } },
    words(31, "Revenue, being read"),
    words(32, "Revenue, just updated"),
    words(33, "Revenue, link expired", { ...pub(33, 1, { project }), status: "expired", expires_at: now - DAY }),
    words(34, "Revenue, files removed", { ...pub(34, 1, { project }), status: "expired", expires_at: now - 40 * DAY }),
    words(35, "Revenue, link turned off", { ...pub(35, 5, { project }), status: "revoked", revoked_at: now - DAY }),
    words(36, "Revenue, removed", { status: "revoked", revoked_at: now - DAY }),
    words(37, "Revenue, offline"),
    words(38, "Revenue, no longer kept"),
    words(39, "Revenue, ends today", { ...pub(39, 1, { project, password: true }), expires_at: now + 5 * 3_600_000 }),
    card(40, "Things to pack", "list", { checklist: true, items: [] }),
    card(41, "From a newer Pill", "blocks", { blocks: [{ type: "hologram", value: 1 }] }),
    card(42, `National debt and ${LONG}`, "blocks", { blocks: [{ type: "trend", value: 38_514_009_845_132.75, currency: "USD", decimals: 2, good: "down", prev: 36_000_000_000_000, points: [36e12, 38.5e12], note: "as counted at the end of the last full working day before the holidays" }, { type: "metrics", items: [{ label: "Atoms on hand", value: 6.02e23 }, { label: "Orders", value: -1_234_567_890, currency: "AED", delta: -98_765.4, good: "up", points: Array.from({ length: 80 }, (_, i) => Math.round(400 * Math.sin(i / 7))) }] }, { type: "facts", items: [{ label: LONG, value: LONG + LONG, note: "one word" }] }] }),
    card(43, "Six phones, every field", "compare", { best: 1, best_label: "Best for the money", options: ["Aurora 12 Pro", "Basalt", "Cinder Mini", "Dune", "Ember Ultra Max", "Fjord"].map((name, i) => ({ name, values: { Price: `AED ${((3 + i) * 1111).toLocaleString("en-US")}`, Battery: `${18 + i} h`, Weight: `${170 + i * 9} g`, Camera: i % 2 ? "50 MP" : LONG.slice(0, 18) } })) }),
    card(44, "Where it all went", "breakdown", { kind: "donut", currency: "AED", total_label: "This year, all accounts together", items: Array.from({ length: 12 }, (_, i) => ({ label: i ? `Part ${i + 1}` : `${LONG}, and what came of it`, value: i ? 90_000 / i : 1_250_000_000 })) }),
    card(45, "Nothing spent", "breakdown", { kind: "donut", currency: "AED", total_label: "So far", items: [{ label: "Rent", value: 0 }, { label: "Food", value: 0 }] }),
    card(46, "Fifty steps to a house", "timeline", { events: Array.from({ length: 50 }, (_, i) => ({ when: `Week ${i + 1}`, text: i === 21 ? `Pour the ${LONG} slab` : `Step ${i + 1}`, state: i < 21 ? "done" : i === 21 ? "now" : undefined })) }),
    card(47, "Night train", "blocks", { blocks: [{ type: "route", from: { name: "Constantinople", time: "21:05" }, to: { name: "Paris Gare de l'Est", time: "08:40", note: "two days on" }, done: 0.2, via: "62 h left" }, { type: "choice", options: [{ id: "a", label: "Take the upper berth, which is cheaper and quieter", votes: 12_500 }, { id: "b", label: "Lower", votes: 0 }] }] }),
    // The agent's own words, a pick in the last column, a whole of three parts and of eight, and long titles beside a note.
    card(51, "Three flats, in short", "compare", { verdict: "Silverene B, for the rent and the pool", best_by: "Rent", best_label: "Best value", options: [{ name: "Marina Gate 2", values: { Rent: "AED 9,500", Size: "84 m²" }, note: "Newest, on a high floor" }, { name: "Silverene B", values: { Rent: "AED 8,200", Size: "78 m²" }, note: "Pool view, free from 1 January" }, { name: "Bay Central", values: { Rent: "AED 8,900", Size: "80 m²" }, note: "Nearest the tram" }] }, {}, "", "All three allow pets and take one cheque."),
    card(52, "Which laptop", "compare", { best: 2, best_label: "Best for the money", options: [{ name: "Slate 14", values: { Price: "AED 5,200", Weight: "1.4 kg" } }, { name: "Slate 16", values: { Price: "AED 6,900", Weight: "1.9 kg" } }, { name: "Fern Air", values: { Price: "AED 4,300", Weight: "1.2 kg" } }] }),
    card(53, "Marathon", "timeline", { big: "12 days left", events: [{ when: "1 Nov", text: "Base miles", state: "done" }, { when: "Today", text: "Longest run", state: "now" }, { when: "9 Jan", text: "Race day" }] }),
    card(54, "Portfolio", "breakdown", { kind: "donut", currency: "USD", items: [{ label: "Shares", value: 6200 }, { label: "Bonds", value: 2700 }, { label: "Cash", value: 1100 }] }),
    card(55, "Eight teams", "breakdown", { kind: "donut", currency: "USD", total_label: "Headcount cost", items: ["Platform", "Product", "Design", "Sales", "Support", "Finance", "Legal", "People"].map((label, i) => ({ label, value: 42_000 - i * 4_800 })) }),
    card(56, "Quarterly revenue by region, before returns", "stat", { value: 48210, currency: "AED", decimals: 0, change: 12.4, good: "up" }, { ...pub(56, 1, { project }), status: "expired", expires_at: now - DAY }),
    card(57, "Quarterly revenue by region, before returns", "stat", { value: 48210, currency: "AED", decimals: 0, change: 12.4, good: "up" }, { ...pub(57, 1, { project }), expires_at: now + 40 * 60_000 }),
    card(58, "Response time", "stat", { value: 42, unit: "ms", change: "+3 ms", change_note: "since the release", good: "down", points: [30, 34, 33, 39, 42] }, { ...pub(58, 3, { project }), url: null }),
    // Long figures side by side; three facts that split where they are too narrow; a stat's own words, short, with no line, and long; a small low.
    card(59, "Shop, year to date", "blocks", { blocks: [{ type: "metrics", items: [{ label: "Profit", value: 1_250_000, currency: "AED", delta: 6.2, good: "up", points: [82, 90, 97, 104, 101, 112, 125] }, { label: "Revenue", value: 12_500_000, currency: "AED", delta: 12.4, good: "up", points: [820, 900, 1010, 1040, 1100, 1190, 1250] }] }, { type: "facts", items: [{ label: "Visits", value: "1,250,000" }, { label: "Baskets", value: "1,187,400" }, { label: "Orders", value: "962,600" }] }] }),
    card(60, "Followers", "stat", { value: "1.2M", unit: "people", change: 4.2, change_note: "past 30 days", good: "up", points: steady(12, (i) => 1_151_000 + i * 4_450) }),
    card(61, "Booking number", "stat", { value: "004512", change_note: "say it at the desk" }),
    card(62, "Delivery", "stat", { value: "Between twelve and fourteen", unit: "days", change: "a day sooner", points: steady(8, (i) => [16, 16, 15, 15, 14, 14, 13, 13][i]) }),
    card(63, "A small coin", "price", { value: 2.1, currency: "USD", series: { "1Y": { points: walk(60, 0.0061, 2.1, 0.01, 19, 6 * DAY).map(([t, v], i) => [t, i ? Math.max(0.0061, v) : 0.0061]) } } }),
    // A short figure beside a long one, whose change drops under it; words with a minus and a scale, a point a day.
    card(64, "Shop today", "blocks", { blocks: [{ type: "metrics", items: [{ label: "Orders", value: 318, delta: 8.1, good: "up", points: [38, 41, 40, 44, 47, 53, 55] }, { label: "Sales", value: 1_250_000, currency: "AED", delta: 12.4, good: "up", points: [820, 900, 1010, 1040, 1100, 1190, 1250] }, { label: "Average basket", value: 1_151_600, currency: "AED", delta: 3.9, good: "up", points: [137, 149, 147, 154, 157, 153, 158] }, { label: "Refunds", value: 1.9, unit: "%", decimals: 1, delta: -0.6, good: "down", points: [2.8, 2.6, 2.7, 2.2, 2.4, 2.0, 1.9] }] }] }),
    card(65, "Cash flow", "stat", { value: "-4.2M", currency: "USD", change: "wider than last week", good: "up", points: midnights([-3.1, -3.4, -3.3, -3.8, -3.6, -4, -4.2]) }),
    card(66, "Sales this week", "stat", { value: "1.2M", currency: "AED", change: 50, change_note: "this week", good: "up", goal: 1.25, points: midnights([0.8, 0.82, 0.9, 0.95, 1, 1.1, 1.2]) }),
  ].map(made);
  return { cards, stuck: { [id(31)]: "wait", [id(37)]: "offline" }, released: [id(34)], gone: [id(38)] };
}
export { id };
