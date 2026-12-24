// Whose work Home's Queue shows: Home's own, or every project's (its All projects switch). Apart from the screen, so what
// leads there from every project's work (Home's Working now) opens it on every project's without loading the screen.

import { createSignal } from "solid-js";

/** Home's queue shows every project's (kept while the page is open). */
const [everywhere, setEverywhere] = createSignal(false, { ownedWrite: true });
export { everywhere, setEverywhere };
