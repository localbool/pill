// The computer use setup lab drawn to HTML on the server, for test/cua-ask-ui.test.mjs: the real part and panel, with
// the hub, the router and the picture store stood in by test/cua-lab.mjs. The world they read is `globalThis.__cua`.

import { renderToString } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { ComputerUsePart } from "../../../src/asks/ComputerUsePart";
import { CuaAccessPanel } from "../../../src/cua/CuaAccessPanel";
import { CUA_NODE } from "../../../src/demo/cuaFixtures";

/** A `computer_use` ask's part, as its card draws it. */
export const part = (ask: Row, o: { live: boolean }) => renderToString(() => <ComputerUsePart ask={ask} part={(ask.parts as Row[])[0]!} inline heading={false} live={o.live} />);

/** The thread's recovery card's panel. */
export const recovery = (o: { thread: string; readOnly?: boolean }) =>
  renderToString(() => (
    <section class="cua-rc">
      <CuaAccessPanel id="cua-rc-t" node={CUA_NODE} mode="recovery" thread={o.thread} readOnly={o.readOnly} />
    </section>
  ));
