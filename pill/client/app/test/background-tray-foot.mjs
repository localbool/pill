// What a thread's foot and live end draw now, read in the page: the background group's one line and whether it waits,
// the live end's own lines and its strip, how many leaves say "… in the background", the group's rows, and its Stop.
// For background-tray-live.test.mjs and background-tray-shots.mjs.

/** What the foot and the live end draw now. */
export const FOOT = `(() => {
  const th = document.querySelector('section.th') ?? document.querySelector('.th');
  const t = document.querySelector('.th .th-foot .tray');
  const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const stop = t?.querySelector('.tray-stop');
  return {
    line: t?.querySelector('.tray-h .tray-n')?.textContent.trim() ?? null,
    waiting: !!t?.hasAttribute('data-waiting'),
    groups: document.querySelectorAll('.th .th-foot .tray').length,
    icons: t ? t.querySelectorAll('.tray-h svg, .tray-h .ic').length : 0,
    le: [...(th?.querySelectorAll('.msgs [data-le]') ?? [])].filter(shown).map((e) => e.getAttribute('data-le') + ': ' + e.textContent.replace(/\\s+/g, ' ').trim()),
    live: [...(th?.querySelectorAll('.msgs .live.in') ?? [])].filter(shown).map((e) => e.textContent.replace(/\\s+/g, ' ').trim()),
    said: [...(th?.querySelectorAll('*') ?? [])].filter((e) => e.children.length === 0 && shown(e) && /in the background$/.test(e.textContent.trim()) && /^(Waiting on )?\\d+ in the background$/.test(e.textContent.trim())).length,
    rows: [...(t?.querySelectorAll('.tray-r') ?? [])].map((r) => [r.querySelector('.tray-1')?.textContent.trim(), r.querySelector('.tray-s')?.textContent.trim(), r.getAttribute('aria-label')]),
    stop: stop ? { text: stop.textContent.trim(), inBar: stop.parentElement?.classList.contains('tray-bar') ?? false, nested: !!stop.closest('.tray-h') || !!t.querySelector('.tray-h button'), height: Math.round(stop.getBoundingClientRect().height) } : null,
  };
})()`;
