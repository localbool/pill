// Mini-apps an agent might write with Pill's card kit (`kit: 1`), each a few plain lines of its own: a savings plan
// (`savings`, cards-v2-fixture.mjs), a loan with every control the kit dresses, longer than a bubble, and a small tip
// calculator. All made up.

import { view, withKit } from "./cards-fixture.mjs";
import { savings } from "./cards-v2-fixture.mjs";

const TIP = `<!doctype html><html><head><title>Split the bill</title></head><body class="stack">
<div class="row"><pill-figure id="each" currency="AED" value="0"></pill-figure><span class="soft">each</span></div>
<pill-tabs id="tip" options="No tip,10%,15%" value="1"></pill-tabs>
<label><span class="row"><span class="soft">People</span><output id="no"></output></span><input id="n" type="range" min="1" max="12" value="4"></label>
<script>
var $=function(i){return document.getElementById(i)};
function draw(){$('no').textContent=$('n').value;$('each').value=Math.round(486*[1,1.1,1.15][$('tip').value]/$('n').value*100)/100}
document.addEventListener('input',draw);document.addEventListener('change',draw);draw();
</script></body></html>`;

const LOAN = `<!doctype html><html><head><title>Loan</title></head><body class="stack">
<div><pill-figure id="pay" currency="AED" value="0"></pill-figure><p class="soft">a month</p></div>
<pill-chart id="c" height="110"></pill-chart>
<div class="key"><span><i style="--k:var(--blue)"></i>Paid back</span><span><i style="--k:var(--teal)"></i>Interest</span></div>
<label><span class="row"><span class="soft">Amount</span><output id="ao"></output></span><input id="a" type="range" min="50000" max="900000" step="10000" value="320000"></label>
<label><span class="soft">Lender</span><select id="l"><option value="4.2">Harbour Bank, 4.2%</option><option value="3.9">Dune Savings, 3.9%</option></select></label>
<label><span class="soft">Name it</span><input id="t" type="text" placeholder="The flat by the marina"></label>
<label><input id="f" type="checkbox" checked>Fixed for the first five years</label>
<table><thead><tr><th>Year</th><th class="num">Left</th><th class="num">Interest</th></tr></thead><tbody id="rows"></tbody></table>
<div class="row"><button id="reset" type="button">Start over</button><button id="ask" class="primary" type="button">Ask for this one</button></div>
<script>
var $=function(i){return document.getElementById(i)},f=function(n){return Math.round(n).toLocaleString('en-US')};
function draw(){var p=+$('a').value,r=$('l').value/1200,n=300,m=p*r/(1-Math.pow(1+r,-n)),left=p,paid=0,cost=0,a=[],b=[],y=[],rows='';
for(var i=0;i<=n;i++){if(i%60===0){a.push(paid);b.push(cost);y.push(String(2026+i/12));if(i&&i<=180)rows+='<tr><td>'+(2026+i/12)+'</td><td class="num">'+f(left)+'</td><td class="num">'+f(cost)+'</td></tr>'}var c=left*r;cost+=c;paid+=m-c;left-=m-c}
$('c').series=[{name:'Paid back',values:a},{name:'Interest',values:b}];$('c').labels=y;$('pay').value=Math.round(m);$('ao').textContent='AED '+f(p);$('rows').innerHTML=rows}
$('reset').onclick=function(){$('a').value=50000;draw()};
$('ask').onclick=function(){pillCard.action({action:'ask',amount:+$('a').value})};
document.addEventListener('input',draw);document.addEventListener('change',draw);draw();
</script></body></html>`;

const PAIR = `<!doctype html><html><head><title>Two ways to pay</title></head><body class="stack">
<div class="row"><div><pill-figure currency="AED" value="446400"></pill-figure><p class="soft">Over 25 years</p></div><div><pill-figure currency="AED" value="98500"></pill-figure><p class="soft">Paid at once</p></div></div>
<div class="row"><span class="soft">Rate</span><span class="up">Down 0.4%</span></div></body></html>`;

/** Two figures side by side (74), as `kitCards` gives the others. */
export const pairCard = (before = "") => ({ card: { ...view(74, "interactive_html", null, "Two ways to pay"), project: null, thread: "thr_stand_in" }, content: { kind: "interactive_html", title: "Two ways to pay", caption: "", subcaption: "", summary: "", page: withKit(PAIR, before), kit: 1 } });

/** Each as the app reads it: 71 the tip, 72 the savings plan, 73 the loan. `before`: put before the kit, a test's own ear. */
export function kitCards(before = "", project = null, thread = "thr_stand_in") {
  return [
    [71, "Split the bill", withKit(TIP, before)],
    [72, "Savings plan", savings()],
    [73, "Loan", withKit(LOAN, before)],
  ].map(([n, title, page]) => ({ card: { ...view(n, "interactive_html", null, title), project, thread }, content: { kind: "interactive_html", title, caption: "", subcaption: "", summary: "", page, kit: 1 } }));
}
