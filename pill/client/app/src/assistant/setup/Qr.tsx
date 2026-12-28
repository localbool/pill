// Step 3's QR (7.7): 168px at the end of the step on the desktop, captioned "Or scan with your phone", made by the
// app's own encoder (`qr.ts`, dark on light in every theme so a phone can scan it). On the phone there is none unless
// a QR is all the plugin shows: there the link opens the app on this phone. The picture is the encoder's own markup,
// from the text alone: nothing the hub sent is ever written into the page as markup.

import type { JSX } from "@solidjs/web";
import { qrSvg } from "../../qr";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/assistant";

/** The caption under the code: a second way on the desktop, the only way when a QR is all there is. */
export const qrCaption = (only: boolean) => (only ? t("assistant.set.scan") : t("assistant.set.orScan"));

export function Qr(props: { text: string; app: string; only: boolean }): JSX.Element {
  return (
    <figure class="uw-qr">
      <div class="uw-qr-p" innerHTML={qrSvg(props.text, { label: t("assistant.set.qr", { app: props.app }) })} />
      <figcaption>{qrCaption(props.only)}</figcaption>
    </figure>
  );
}
