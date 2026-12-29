// React and Reply beside a card, for a window with a mouse of any width (`architecture/pill-link-cards/design-v2` §8):
// each card's message is given the keyboard's focus, so its two buttons show as a hover shows them, then Reply itself.
// What is wrong, in words: Reply not shown, cut by the chat's edge, or the chat moved sideways to it. For any engine.

/** A page's expression: a function of how many cards must be there at least, answering with what it found. */
export const REPLIES = `(async (least) => {
  const out = [];
  const log = document.querySelector('.iac-log');
  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return ['the page has no mouse, so nothing here is proven'];
  if (log.scrollWidth > log.clientWidth) out.push('the chat goes sideways ' + log.scrollWidth + '>' + log.clientWidth);
  const cards = [...log.querySelectorAll('.iac-card[data-card]')];
  if (cards.length < least) out.push('only ' + cards.length + ' cards');
  // Who has the focus, for when Reply is not shown: it failed once in WebKit, and nothing said why.
  const focus = (m) => { const a = document.activeElement; return ' (focus: ' + (a ? a.tagName.toLowerCase() + '.' + String(a.className).trim().replace(/\\s+/g, '.') : 'none') + (a === m ? ', the message' : m.contains(a) ? ', in the message' : ', elsewhere') + ', focus-visible ' + m.matches(':focus-visible') + ', window ' + document.hasFocus() + ', still there ' + m.isConnected + ')'; };
  const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 160)));
  for (const card of cards) {
    const n = card.dataset.card.slice(-2);
    const message = card.closest('.iac-bw');
    message.scrollIntoView({ block: 'center' });
    message.focus({ focusVisible: true });
    await frame();
    const acts = message.querySelector('.iac-acts');
    const edge = log.getBoundingClientRect().left + log.clientWidth;
    const look = (when) => {
      const reply = [...acts.querySelectorAll('.iac-act')].at(-1).getBoundingClientRect();
      if (getComputedStyle(acts).visibility !== 'visible') out.push(n + ' Reply is not shown ' + when + focus(message));
      if (reply.width < 20 || reply.right > edge + 0.5) out.push(n + ' Reply is cut by ' + Math.round(reply.right - edge) + 'px ' + when);
      if (log.scrollLeft !== 0) out.push(n + ' the chat moved sideways by ' + log.scrollLeft + ' ' + when);
    };
    look('with its message in focus');
    [...acts.querySelectorAll('.iac-act')].at(-1).focus({ focusVisible: true });
    await frame();
    look('in focus itself');
  }
  document.activeElement?.blur();
  return out;
})`;
