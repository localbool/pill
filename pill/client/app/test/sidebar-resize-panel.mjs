// Opens a deliverable beside its thread from its card's preview, for the sidebar-resize test and pictures
// (waves/active #30331). ThreadLayout starts at zero: wait for its ResizeObserver to measure the desktop pane wide
// enough (900px) before the card chooses between Expanded and Beside, bring the preview into view, let two frames
// settle, then click the preview itself. The card's action button can open Compare; the preview always opens the file.

const J = JSON.stringify;

/** The card preview's selector expression, for `app.run`/`app.until`. */
export const deliverableCrop = (deliverable) => `document.querySelector(${J(`.dlc[data-deliverable=${J(deliverable)}] .dlc-crop`)})`;

/** Waits for the deliverable's card preview in a measured desktop pane, then clicks it. */
export async function openDeliverableBeside(app, deliverable, timeout = 30_000) {
  const crop = deliverableCrop(deliverable);
  await app.until(`(async () => {
    const target = ${crop};
    const pane = target?.closest('.app.r27:not(.phn) > .th.pane');
    if (!pane || pane.clientWidth < 900) return false;
    target.scrollIntoView({ block: "center" });
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return target === ${crop} && pane.clientWidth >= 900 && target.getClientRects().length > 0;
  })()`, timeout);
  await app.run(`(${crop}.click(), true)`);
}
