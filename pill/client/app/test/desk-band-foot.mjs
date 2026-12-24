// What stands between a thread's last line and its foot, read in the page: whether the Desk's band is drawn and holds
// anything, how tall the Desk is, and the pixels from the last turn to the background group's hairline (or to the
// composer, with no group). For desk-band-status.test.mjs and desk-band-capsules-shots.mjs. And the app opened on a hub told
// whether it offers capsules (`onHub`), for those and thread-foot-browser.test.mjs.

/** What a hub is told (`PILL_HUB_FEATURES`) to draw Pill Pals, or capsules in their place, whichever its track offers. */
export const PALS = "-capsules";
export const CAPSULES = "capsules";
/**
 * The app `open` starts, on a hub told `features` over what its track offers: said each time, so no test's pals or
 * capsules hang on the track `feat:capsules` has reached. The demo reads it as it starts, so it is put back once open.
 */
export async function onHub(features, open) {
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ ...JSON.parse(had || "{}"), PILL_HUB_FEATURES: features });
  try {
    return await open();
  } finally {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  }
}

/**
 * The sidebar's width in the owner's report, in CSS pixels, read off the picture (iPad 13" on its side, 1376x1032). At
 * the default (a fifth of the window, 275px) that pane is wide and has no band; dragged out this far it leaves 76px
 * beside the composer, 4 short of the room a wide pane needs, so the pane is a narrow one.
 */
export const OWNER_SIDEBAR = 403;
/** Sets the sidebar's width as the member's own drag leaves it (sidebarResize.ts), and opens the page again with it. */
export async function setSidebar(app, width) {
  await app.run(`(localStorage.setItem('pill.sidebar.width.v1', '${width}'), window.__beforeReload = true, true)`);
  await app.send("Page.reload");
  await app.until(`!window.__beforeReload && typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
}

/** The thread's foot as laid out now, in CSS pixels. */
export const FOOT_GAP = `(() => {
  const th = document.querySelector('section.th') ?? document.querySelector('.th');
  const s = th.querySelector(':scope > .msgs'), desk = th.querySelector(':scope > .desk'), band = desk?.querySelector(':scope > .desk-band');
  const tray = th.querySelector(':scope > .th-foot > .tray'), cmp = th.querySelector(':scope > .cmp');
  const px = (n) => Math.round(n * 10) / 10;
  const box = (e) => e?.getBoundingClientRect() ?? null;
  const drawn = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const turn = [...s.querySelectorAll(':scope > [data-k]')].filter(drawn).pop();
  const next = box(tray) ?? box(cmp);
  const pane = box(s);
  return {
    capsules: document.documentElement.hasAttribute('data-capsule'),
    coarse: matchMedia('(pointer: coarse)').matches,
    state: desk?.dataset.desk ?? null,
    wide: !!desk?.hasAttribute('data-wide'),
    line: tray?.querySelector('.tray-h .tray-n')?.textContent.trim() ?? null,
    waiting: !!tray?.hasAttribute('data-waiting'),
    bands: th.querySelectorAll('.desk-band').length,
    over: !!band?.classList.contains('over'),
    up: !!band?.classList.contains('up'),
    pos: band ? getComputedStyle(band).position : null,
    bandH: band ? px(box(band).height) : 0,
    empty: !!band && ![...band.children].some(drawn),
    st: band?.querySelector('.desk-st')?.textContent ?? null,
    jump: !!band?.querySelector('.desk-dn'),
    deskH: desk ? px(box(desk).height) : null,
    paneH: px(pane.height),
    padB: parseFloat(getComputedStyle(s).paddingBottom),
    spb: getComputedStyle(s).scrollPaddingBottom,
    // From the pane's foot to what is under it: what the Desk's row takes.
    paneToNext: next ? px(next.top - pane.bottom) : null,
    // From the last turn's foot to the same: what a reader sees as the gap, while the end is held.
    turnToNext: next && turn ? px(next.top - box(turn).bottom) : null,
    gap: Math.round(s.scrollHeight - s.scrollTop - s.clientHeight),
  };
})()`;
