// One reply on its own, for test/reply-stream.test.mjs: its words set by hand
// as if they streamed, and every markdown renderer made counted (the test's
// build points `@pierre/words/html` at a stand-in that records each one).

import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { Reply } from "../../../src/md/Reply";
import { loadWords } from "../../../src/md/Words";

const [text, setText] = createSignal("", { ownedWrite: true });
const [live, setLive] = createSignal(true, { ownedWrite: true });

loadWords();
render(() => <Reply text={text()} live={live()} id="t1-b1" thread="thr_test" messageable={false} />, document.getElementById("app")!);

(window as unknown as { __reply: unknown }).__reply = {
  set(next: string, streaming = true) {
    setText(next);
    setLive(streaming);
    flush();
  },
};
