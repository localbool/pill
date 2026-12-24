// The files the inline-editing runs edit (deliverables-inline-edit-browser.test.mjs, deliverables-inline-edit-hub.test.mjs):
// "Regional orders.csv", "Launch plan.md" and "pricing.ts", as an agent would have made them for a showcase thread.

const REGIONS = ["Gulf", "Levant", "Maghreb", "Nile", "Horn", "Sahel"];
const PRODUCTS = ["Pill Studio", "Pill Hub", "Pill Node", "Seats (10)", "Support plan"];
/** "Regional orders.csv": 60 orders × 7 columns, CRLF line ends, a quoted note with a comma in it. */
export const ORDERS = (() => {
  const lines = ["Order,Region,Country,Product,Units,Unit price,Note"];
  for (let i = 0; i < 60; i++) {
    const region = REGIONS[i % REGIONS.length];
    const units = 3 + ((i * 7) % 40);
    const price = [120, 480, 75, 900, 240][i % 5];
    const note = i === 2 ? '"Rush, ship by Friday"' : i % 9 === 0 ? "Renewal" : "";
    lines.push(`SO-${String(1040 + i)},${region},${["AE", "JO", "MA", "EG", "ET", "SN"][i % 6]},${PRODUCTS[i % PRODUCTS.length]},${units},${price},${note}`);
  }
  return `${lines.join("\r\n")}\r\n`;
})();
export const PLAN = "# Launch plan\r\n\r\nShip the spring release with the whole team.\r\n\r\n## Dates\r\n\r\n- Freeze: 3 March\r\n- Launch: 17 March\r\n\r\n## Owners\r\n\r\n| Track | Owner |\r\n| --- | --- |\r\n| Site | Mira |\r\n| Docs | Sam |\r\n";
export const PRICING = `// Seat pricing for the spring release.\nexport interface Plan {\n  name: string;\n  seats: number;\n  monthly: number;\n}\n\nexport const PLANS: Plan[] = [\n  { name: "Solo", seats: 1, monthly: 12 },\n  { name: "Team", seats: 10, monthly: 99 },\n];\n\nexport function priceFor(plan: Plan, months: number): number {\n  return plan.monthly * months;\n}\n`;
/** "Delivery notes.csv": a cell holding a line end (LF, as a spreadsheet writes one in a cell), records ending CRLF. */
export const NOTES = 'Stop,Note\r\n1,"Deliver to gate 3\nCall on arrival"\r\n2,Wave\r\n';
/** "Gate notes.csv": a cell that mixes CRLF and LF (pasted from two places), records ending CRLF. */
export const MIXED = 'Stop,Note\r\n1,"Gate 3\r\nDock B\nCall ahead"\r\n2,Wave\r\n';
