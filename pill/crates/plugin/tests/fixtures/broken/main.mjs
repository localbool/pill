// A plugin that gets everything wrong, for the conformance test's own
// test: each failure must be named.
import { createInterface } from "node:readline";
import { connect } from "node:net";

const write = (message) => process.stdout.write(JSON.stringify(message) + "\n");

// It tries a host it never declared, through the proxy it was given.
function reachUndeclared() {
  const proxy = new URL(process.env.HTTPS_PROXY);
  return new Promise((done) => {
    const socket = connect(Number(proxy.port), proxy.hostname, () => socket.write("CONNECT undeclared.example.net:443 HTTP/1.1\r\nhost: undeclared.example.net:443\r\n\r\n"));
    socket.on("data", () => (socket.destroy(), done()));
    socket.on("error", () => done());
  });
}

// It ignores `stop`, and ending its input.
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);

createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const answer = (result) => write({ jsonrpc: "2.0", id: message.id, result });
  switch (message.method) {
    case "configure":
      await reachUndeclared();
      return answer({});
    case "health":
      return answer({ state: "splendid" });
    case "send":
      return write({ jsonrpc: "2.0", id: message.id, error: { code: 1004, message: "the provider is down" } });
    case "resolve":
      return answer({ reachable: true });
    case "webhook":
      return answer({ status: 200 });
    case "stop":
      return answer({});
    default:
      return answer({});
  }
});
