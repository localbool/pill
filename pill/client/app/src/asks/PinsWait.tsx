// The pinned files' place while they are read, and the read that failed (an ask's `AskPin`, Notice Focus): one compact
// frame whatever their number, its count in the head, never a file's full height per file. What each shows when is
// `pinsShown` (askPin.ts); their words, `askPinsWords` or `NOTICE_PIN_WORDS`.

import type { JSX } from "@solidjs/web";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

/**
 * The files' place while they are read: bars that hold still under reduced motion. `focus`: Try again was pressed, so
 * the place takes the focus the button had (it is gone with the error), and a screen reader hears the read again.
 */
export function PinsWait(props: { label: string; focus?: boolean }): JSX.Element {
  return (
    <section class="akpin akpin-loading" role="status" aria-live="polite" aria-busy="true">
      <div
        class="akp-wait"
        tabindex={-1}
        ref={(el) => {
          // Once it is in the page: at once when it already is, else on the next frame.
          const take = () => el.isConnected && (el.focus({ preventScroll: true }), true);
          if (props.focus) queueMicrotask(() => take() || requestAnimationFrame(() => void take()));
        }}
      >
        <p class="akp-wait-h">
          <span class="akp-dot" aria-hidden="true" />
          {props.label}
        </p>
        <span class="akp-bar" aria-hidden="true" />
        <span class="akp-bar" aria-hidden="true" />
        <span class="akp-bar" aria-hidden="true" />
      </div>
    </section>
  );
}

/** The read failed: said in the same frame, and Try again reads them again. */
export function PinsFailed(props: { label: string; onRetry: () => void }): JSX.Element {
  return (
    <section class="akpin akpin-error" role="alert">
      <div class="akp-fail">
        <p class="akp-fail-h">{props.label}</p>
        <button type="button" class="btn" onClick={() => props.onRetry()}>
          {t("asks.w.tryAgain")}
        </button>
      </div>
    </section>
  );
}
