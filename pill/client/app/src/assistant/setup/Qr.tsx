// Step 3's QR (7.7): 168px at the end of the step on the desktop, captioned "Or scan with your phone", made by the
// app's own encoder (`qr.ts`, dark on light in every theme so a phone can scan it). On the phone there is none unless
// a QR is all the plugin shows: there the link opens the app on this phone. The picture is the encoder's own markup,
// from the text alone: nothing the hub sent is ever written into the page as markup.

import type { JSX } from "@solidjs/web";
import { qrSvg } from "../../qr";

/** The caption under the code: a second way on the desktop, the only way when a QR is all there is. */
export const qrCaption = (only: boolean) => (only ? "Scan this with your phone" : "Or scan with your phone");

export function Qr(props: { text: string; app: string; only: boolean }): JSX.Element {
  return (
    <figure class="uw-qr">
      <div class="uw-qr-p" innerHTML={qrSvg(props.text, { label: `QR code that opens ${props.app} on your phone` })} />
      <figcaption>{qrCaption(props.only)}</figcaption>
    </figure>
  );
}
