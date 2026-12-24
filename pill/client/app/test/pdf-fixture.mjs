// A PDF of many pages, made here for the browser runs: each page a report's page (its title, its number, a few
// lines and a figure), padded so the file is large enough that reading it whole would show. Plain PDF 1.4, Helvetica
// (a standard font: pdf.js loads nothing for it), one content stream per page, a classic cross-reference table, and a
// balanced page tree (`/Pages` nodes of at most `FANOUT` kids, each with its `/Count`), as Acrobat, LaTeX and Chrome
// write one. With `flat`, every page is a kid of the root, as some writers do: pdf.js then reads every page's
// dictionary to check the last page before the first is drawn (its `checkLastPage`), wherever they lie in the file.

const FANOUT = 16;

/** `pages` pages, each about `pad` bytes more than its words: the PDF's bytes. */
export function reportPdf({ pages = 2219, pad = 1024, title = "KOVA management report", flat = false } = {}) {
  const parts = [];
  const offsets = [];
  let at = 0;
  const put = (s) => {
    const b = Buffer.from(s, "latin1");
    parts.push(b);
    at += b.length;
  };
  const obj = (n, body) => {
    offsets[n] = at;
    put(`${n} 0 obj\n${body}\nendobj\n`);
  };
  put("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  // The page tree: leaves are the pages (`4 + 2i`); inner nodes are numbered after every page and its content, and
  // written after them, beside the cross-reference table. Each node: its kids, its count, its parent.
  let next = 4 + 2 * pages;
  const parentOf = new Map();
  const nodes = [];
  let level = Array.from({ length: pages }, (_, i) => ({ n: 4 + 2 * i, count: 1 }));
  if (flat) level.forEach((k) => parentOf.set(k.n, 2));
  while (!flat && level.length > FANOUT) {
    const up = [];
    for (let i = 0; i < level.length; i += FANOUT) {
      const kids = level.slice(i, i + FANOUT);
      const n = next++;
      const count = kids.reduce((c, k) => c + k.count, 0);
      for (const k of kids) parentOf.set(k.n, n);
      nodes.push({ n, kids, count });
      up.push({ n, count });
    }
    level = up;
  }
  for (const k of level) parentOf.set(k.n, 2);
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Kids [${level.map((k) => `${k.n} 0 R`).join(" ")}] /Count ${pages} >>`);
  obj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const esc = (s) => s.replace(/[()\\]/g, (c) => `\\${c}`);
  for (let i = 0; i < pages; i++) {
    const n = i + 1;
    const lines = [
      `Section ${Math.ceil(n / 12)}: operating results`,
      `Net revenue for the period was ${(1200 + ((n * 37) % 900)).toLocaleString("en-US")}k, against a plan of 1,500k.`,
      `Cost of sales held at ${40 + (n % 9)}% of revenue; margin moved ${(n % 7) - 3} points.`,
      "Liquidity stays above the board's floor in every month of the quarter.",
    ];
    const text = lines.map((l, k) => `BT /F1 13 Tf 72 ${620 - k * 22} Td (${esc(l)}) Tj ET`).join("\n");
    const bars = [0, 1, 2, 3, 4, 5].map((k) => `${0.25 + k * 0.1} 0.35 0.45 rg ${90 + k * 70} 220 46 ${60 + ((n * (k + 3)) % 140)} re f`).join("\n");
    const content =
      `0.2 0.2 0.2 rg\nBT /F1 26 Tf 72 720 Td (${esc(title)}) Tj ET\n` +
      `BT /F1 15 Tf 72 690 Td (Page ${n} of ${pages}) Tj ET\n${text}\n0.85 0.85 0.85 RG 1 w 72 200 m 540 200 l S\n${bars}\n` +
      `% ${"x".repeat(Math.max(0, pad))}\n`;
    obj(4 + 2 * i, `<< /Type /Page /Parent ${parentOf.get(4 + 2 * i)} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`);
    obj(5 + 2 * i, `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`);
  }
  for (const node of nodes) obj(node.n, `<< /Type /Pages /Parent ${parentOf.get(node.n)} 0 R /Kids [${node.kids.map((k) => `${k.n} 0 R`).join(" ")}] /Count ${node.count} >>`);
  const count = next;
  const xref = at;
  let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let n = 1; n < count; n++) table += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
  put(table);
  put(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}
