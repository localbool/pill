// A screen reader's words (`.sr`, and the kit's `.u-sr`) on an ask's card stay with what they name. Each is held at the
// start edge of the box that places it (`.bd .sr`, app.css; `.u-sr`, unified.css): a host with no placing box of its own
// leaves its words at the start of some box further out (an answer field's `.akf` label, a read option's `, chosen`, a
// script approval's heading, a proposal's label, the figures' caption: itm_01MAFGMWKWE586SEXVFFTPD0F2, #52501 M1; a stat
// chart's ` up`, a secret's fields: itm_01MAFY0BD8PEKAGHHX87VWAFZ1, #53604).
//
// `srOutside(card)` is page code: `card` is page code for the card's element (the ask's own screen, `.main.akv`, or an
// ask in a thread, `article.ask`). It returns each drawn `.sr` and `.u-sr` under the card that no box inside the card
// places (`offsetParent`), or whose rect runs past the card's left or right edge, said as its words, its rect and what
// placed it. The card itself is a placing box (`.bd article.ask.ask,.bd .main.akv`, app.css), the last resort that keeps
// them on the card (ask-sr-bounds.test.mjs), so words placed by it are said too: else no host's own box is ever checked.
// A card that is not there is said too, never passed.

export const srOutside = (card) => `(() => {
  const c = ${card};
  if (!c) return ['no card'];
  const r = c.getBoundingClientRect();
  const name = (e) => (e ? e.tagName.toLowerCase() + '.' + (e.getAttribute('class') ?? '').trim().replace(/\\s+/g, '.') : 'none');
  const out = [];
  for (const e of c.querySelectorAll('.sr, .u-sr')) {
    if (!e.getClientRects().length) continue;
    const o = e.offsetParent;
    const b = e.getBoundingClientRect();
    const placed = !!o && o !== c && c.contains(o);
    const inside = b.left >= r.left - 0.5 && b.right <= r.right + 0.5;
    if (placed && inside) continue;
    out.push(JSON.stringify((e.textContent ?? '').trim().slice(0, 40)) + ' in ' + name(e.parentElement) + ' ' + Math.round(b.left) + '..' + Math.round(b.right) + ' (card ' + Math.round(r.left) + '..' + Math.round(r.right) + '; placed by ' + name(o) + (placed ? '' : o === c ? ', the card itself' : ', outside the card') + ')');
  }
  return out;
})()`;
