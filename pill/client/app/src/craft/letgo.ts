// The wait's own screen closes at once, and is let go of instead: a still picture of it goes out over the app. It is no
// window of the kit's (those leave by kit/leaving.ts), and stands under the capsule, which the kit's pictures are over.

import { after, less } from "./clock";

/** Nothing in the picture is live: no name, no focus, no motion of its own. `without`: what is left out of it. */
export function letGo(el: HTMLElement | null, ms: number, without: string): void {
  if (!el || less()) return;
  const g = el.cloneNode(true) as HTMLElement;
  g.querySelector(without)?.remove();
  for (const x of [g, ...g.querySelectorAll("[id]")]) x.removeAttribute("id");
  g.classList.add("cft-gone");
  g.setAttribute("aria-hidden", "true");
  g.inert = true;
  g.style.inset = "0";
  // within the app's frame, whose type and colours it is in
  (document.querySelector(".scr.app")?.parentElement ?? document.body).append(g);
  g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: "ease-out", fill: "forwards" });
  after(ms + 20, () => g.remove());
}
