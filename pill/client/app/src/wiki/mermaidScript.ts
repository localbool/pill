// Mermaid's standalone bundle as text, for the diagram frame's inline script (`diagramFrame.ts`): imported only when a
// page has a diagram, so it is a chunk of its own that the app's first load never names. It holds every diagram kind in
// one file (no chunk of it is fetched later: the frame's policy lets it fetch none) and sets `window.mermaid` in the frame
// it runs in. Shipped as published: it runs where `Object.prototype` is frozen, as Windows' WebView2 has it in every frame
// (`test/freeze-prototype-chunks.test.mjs`).

import mermaid from "mermaid/dist/mermaid.min.js?raw";

export default mermaid;
