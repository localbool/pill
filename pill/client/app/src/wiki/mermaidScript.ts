// Mermaid's standalone bundle as text, for the diagram frame's inline script (`diagramFrame.ts`): imported only when a
// page has a diagram, so it is a chunk of its own that the app's first load never names. It holds every diagram kind in
// one file (no chunk of it is fetched later) and sets `window.mermaid` in the frame it runs in.

import mermaid from "mermaid/dist/mermaid.min.js?raw";

export default mermaid;
