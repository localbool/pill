// Sidebar Pages (S3) tests: a stand-in for `MessageChannel` / `MessagePort`, delivering as the browser does (later,
// in order, as a structured clone) but on microtasks, so a test can `await flush()` and see it. A closed port, or one
// whose partner is closed, delivers nothing.

export class FakePort {
  constructor() {
    this.other = null;
    this.closed = false;
    this.started = false;
    this.onmessage = null;
    this.sent = [];
  }
  postMessage(m) {
    if (this.closed) return;
    const data = structuredClone(m);
    this.sent.push(data);
    const to = this.other;
    queueMicrotask(() => {
      if (!to || to.closed || this.closed) return;
      if (typeof to.onmessage === "function") to.onmessage({ data });
    });
  }
  start() {
    this.started = true;
  }
  close() {
    this.closed = true;
  }
}

export class FakeChannel {
  constructor() {
    this.port1 = new FakePort();
    this.port2 = new FakePort();
    this.port1.other = this.port2;
    this.port2.other = this.port1;
  }
}
