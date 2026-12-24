// The board's icons: one thin stroke (1.4px at 16px), drawn once per screen.

import type { JSX } from "@solidjs/web";

const SPRITE = `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>
<symbol id="bi-menu" viewBox="0 0 16 16"><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/></symbol>
<symbol id="bi-panel" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="2"/><path d="M6 3v10"/></symbol>
<symbol id="bi-inspect" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="2"/><path d="M10 3v10"/></symbol>
<symbol id="bi-hash" viewBox="0 0 16 16"><path d="M6.5 2.5 5 13.5M11 2.5l-1.5 11M2.5 6h11M2 10.5h11"/></symbol>
<symbol id="bi-plus" viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></symbol>
<symbol id="bi-search" viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></symbol>
<symbol id="bi-x" viewBox="0 0 16 16"><path d="m4 4 8 8M12 4l-8 8"/></symbol>
<symbol id="bi-reply" viewBox="0 0 16 16"><path d="M4 3v5a3 3 0 0 0 3 3h6"/><path d="M10.5 8.5 13 11l-2.5 2.5"/></symbol>
<symbol id="bi-down" viewBox="0 0 16 16"><path d="M8 3v10M4 9l4 4 4-4"/></symbol>
<symbol id="bi-dots" viewBox="0 0 16 16"><circle cx="4" cy="8" r=".7"/><circle cx="8" cy="8" r=".7"/><circle cx="12" cy="8" r=".7"/></symbol>
<symbol id="bi-pin" viewBox="0 0 16 16"><path d="M6 2.5h4l-.5 4 2 2h-7l2-2zM8 8.5V14"/></symbol>
<symbol id="bi-back" viewBox="0 0 16 16"><path d="M10 3.5 5.5 8l4.5 4.5"/></symbol>
<symbol id="bi-link" viewBox="0 0 16 16"><path d="M7 9a3 3 0 0 0 4.2.2l2-2a3 3 0 0 0-4.2-4.2l-.8.8"/><path d="M9 7a3 3 0 0 0-4.2-.2l-2 2A3 3 0 0 0 7 13l.8-.8"/></symbol>
</defs></svg>`;

export function BoardSprite(): JSX.Element {
  return <div class="ab-sprite" aria-hidden="true" innerHTML={SPRITE} />;
}

export function I(props: { i: string; class?: string }): JSX.Element {
  return (
    <svg class={props.class ? `ab-i ${props.class}` : "ab-i"} aria-hidden="true">
      <use href={`#bi-${props.i}`} />
    </svg>
  );
}
