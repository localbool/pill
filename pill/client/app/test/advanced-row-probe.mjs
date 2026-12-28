// Whether Settings' "Advanced" rows (settings/Advanced.tsx, `AdvancedRow`) stand as the rows round them do, read from the
// page: settings-advanced-live.test.mjs holds it, settings-advanced-shots.mjs says it of each picture.

/**
 * In the page: what is wrong with each Advanced row drawn, [] for none. Its name starts where its neighbours' do, to half
 * a pixel, and the rows it opens 16 further in; all of them end on one edge; it is no lower than `least`; the next row
 * starts where it ends; its arrow's ink ends on the edge every row's does, down while it is shut and turned over while it
 * is open; no line, no shadow. On a phone it goes on in the one panel its neighbours stand on, rounded at that panel's two ends alone.
 */
export const ALIGNED = `(() => {
  const wrong = [], phone = document.documentElement.dataset.uAt === 'phone', finger = matchMedia('(pointer: coarse)').matches;
  const box = (e) => e.getBoundingClientRect(), css = (e) => getComputedStyle(e), near = (a, b, by = 0.5) => Math.abs(a - b) <= by;
  const drawn = (e) => e.getClientRects().length > 0;
  const rtl = document.documentElement.dir === 'rtl' || !!document.querySelector('.us-page, .pjp')?.closest('[dir=rtl]');
  const nameOf = (r) => r.querySelector('.us-row-n') ?? r.querySelector('.pjr-n > span') ?? r.querySelector('.pjr-n');
  const start = (r) => { const g = document.createRange(); g.selectNodeContents(nameOf(r)); const b = g.getBoundingClientRect(); return rtl ? b.right : b.left; };
  const clear = (c) => /, 0\\)$|transparent/.test(c);
  const least = phone ? 48 : 44;
  for (const row of [...document.querySelectorAll('.adv-r')].filter(drawn)) {
    const adv = row.parentElement, at = (row.getAttribute('aria-label') || '') + (row.getAttribute('aria-expanded') === 'true' ? ' (open)' : ''), say = (w) => wrong.push(at + ': ' + w);
    const list = row.matches('.us-row');
    const over = [...adv.parentElement.children].filter((e) => e !== adv).map((e) => (list ? e.querySelector(':scope > .us-row') : e.matches('.pjr') ? e : null)).filter((e) => e && drawn(e));
    const inner = [...adv.querySelectorAll(list ? '.adv-b .us-row' : '.adv-b > .pjr')].filter(drawn);
    if (!over.length) { say('no row beside it'); continue; }
    if (nameOf(row).textContent.trim() !== 'Advanced') say('says ' + nameOf(row).textContent);
    // Which edge a row starts and ends on, and how far further in than Advanced.
    const from = (r) => (rtl ? box(r).right : box(r).left), to = (r) => (rtl ? box(r).left : box(r).right), further = (a, b) => (rtl ? b - a : a - b);
    for (const r of [...over, ...inner]) {
      const n = nameOf(r).textContent.trim(), set = inner.includes(r) ? 16 : 0;
      if (!near(further(start(r), start(row)), set)) say(n + ' starts ' + further(start(r), start(row)) + ' further in, not ' + set);
      // On a phone's project page each row is its own stretch of the panel, whole from edge to edge.
      const boxSet = phone && !list ? 0 : set;
      if (!near(further(from(r), from(row)), boxSet)) say(n + "'s box starts " + further(from(r), from(row)) + ' further in, not ' + boxSet);
      if (!near(to(r), to(row))) say(n + ' ends at ' + to(r) + ', not ' + to(row));
      if (css(nameOf(r)).font !== css(nameOf(row)).font || css(nameOf(r)).color !== css(nameOf(row)).color) say('its name is not said as ' + n + ' is');
    }
    if (box(row).height < least - 0.5) say('is ' + box(row).height + ' tall');
    const run = [over.at(-1), row, ...inner];
    for (let i = 1; i < run.length; i++) if (!near(box(run[i]).top, box(run[i - 1]).bottom)) say(nameOf(run[i]).textContent.trim() + ' starts ' + (box(run[i]).top - box(run[i - 1]).bottom) + ' off the row over it');
    for (const e of [adv, row, ...adv.querySelectorAll(':scope > .adv-b')]) {
      if (css(e).boxShadow !== 'none') say('has a shadow');
      for (const s of ['Top', 'Right', 'Bottom', 'Left']) if (parseFloat(css(e)['border' + s + 'Width']) && !clear(css(e)['border' + s + 'Color'])) say('has a line');
    }
    // Its arrow's ink (the drawn path and half its line): on the desktop's and the tablet's frame it ends on the row's own
    // end edge, as the pills beside it do; on a phone where the arrow of a row beside it does, or that of the page's rows
    // that open one.
    const arrow = row.querySelector('.us-row-e use, .pjr-e use'), end = (e) => { const r = box(e.closest('.us-row, .pjr')), g = e.closest('svg'), i = box(e); return (rtl ? i.left - r.left : r.right - i.right) - (parseFloat(css(g).strokeWidth) / 2) * (box(g).width / 24); };
    if (!phone) { if (!near(end(arrow), 0, 1)) say('its arrow ends ' + end(arrow) + ' in, not on the edge'); }
    else {
      const other = list ? over.map((r) => r.querySelector('.us-pick-c use')).find((e) => e && drawn(e.closest('svg'))) : [...document.querySelectorAll('button.pjr:not(.adv-r) .pjr-e use')].find((e) => drawn(e.closest('svg')));
      if (!other) say('no arrow to stand under');
      else if (!near(end(arrow), end(other), 1)) say('its arrow ends ' + end(arrow) + " in, its neighbour's " + end(other));
    }
    // Which way it points: the mark drawn down, and turned over by its own \`scale\` alone (its box says no more than that it lies).
    const open = row.getAttribute('aria-expanded') === 'true', mark = arrow.closest('svg'), m = css(mark), u = css(arrow);
    if (arrow.getAttribute('href') !== '#i-down') say('its arrow is ' + arrow.getAttribute('href'));
    if ((m.scale === 'none' ? '1' : m.scale) !== (open ? '1 -1' : '1')) say('its arrow is scaled ' + m.scale);
    for (const [what, v] of [['transform', m.transform], ['rotate', m.rotate], ['transform', u.transform], ['rotate', u.rotate], ['scale', u.scale]]) if (v !== 'none') say('its arrow has a ' + what + ' of ' + v);
    if (!phone) continue;
    const probe = document.createElement('i'); probe.style.background = 'var(--u-panel)'; document.querySelector('.us-page, .pjp').append(probe);
    const panel = css(probe).backgroundColor; probe.remove();
    const round = (e) => ({ top: parseFloat(css(e).borderTopLeftRadius), bottom: parseFloat(css(e).borderBottomLeftRadius) });
    if (list) {
      const ul = adv.parentElement;
      if (css(ul).backgroundColor !== panel || !round(ul).top || !round(ul).bottom) say('its list is no panel');
      for (const e of [adv, row, ...adv.querySelectorAll('.adv-b, .adv-b > .us-rows')]) if (!clear(css(e).backgroundColor) || round(e).bottom) say(e.className + ' is a surface of its own');
    } else {
      for (const r of run) if (css(r).backgroundColor !== panel) say(nameOf(r).textContent.trim() + ' is off the panel');
      for (const r of run.slice(1)) if (round(r).top) say(nameOf(r).textContent.trim() + ' rounds its top inside the panel');
      for (const r of run.slice(0, -1)) if (round(r).bottom) say(nameOf(r).textContent.trim() + ' rounds its foot inside the panel');
      if (!round(run.at(-1)).bottom) say('the panel ends square');
    }
  }
  return wrong;
})()`;

/** In the page: each chosen value in an Advanced part, its summary or a thread's menu that is cut short, [] for none. */
export const VALUES_CUT = `(() => {
  const wrong = [], drawn = (e) => e.getClientRects().length > 0;
  // A chosen value: as words beside the select where the frame draws them so, else the select's own against its room.
  for (const v of [...document.querySelectorAll('.adv-b :is(.sel-v, .us-pick-v), .adv-s, [role=menu] .pcm-v')].filter(drawn)) if (v.scrollWidth > v.clientWidth + 1) wrong.push('value cut short: ' + v.textContent.trim());
  for (const e of [...document.querySelectorAll('.adv-b select')].filter((e) => drawn(e) && getComputedStyle(e).opacity !== '0' && ![...(e.closest('.us-row, .pjr, .sel') ?? e).querySelectorAll('.sel-v, .us-pick-v')].some(drawn))) {
    const c = getComputedStyle(e), m = document.createElement('span');
    m.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
    m.style.font = c.font; m.style.letterSpacing = c.letterSpacing;
    m.textContent = e.selectedOptions[0]?.textContent ?? '';
    e.parentElement.append(m);
    const need = m.getBoundingClientRect().width;
    m.remove();
    if (need > e.getBoundingClientRect().width - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) + 0.5) wrong.push('value cut short: ' + e.selectedOptions[0]?.textContent);
  }
  return wrong;
})()`;
