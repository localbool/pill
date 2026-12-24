// The app's media stream worker (`src/files/relayStream.ts`): a video or a recording read over pill.link plays from
// `/__pill_stream/<streamId>` on the app's own origin, and this answers it by HTTP Range, asking the page that opened
// the stream for each range's bytes over a `MessageChannel` (one block's part per pull, so a player that reads slowly
// is never sent more than it takes). It keeps nothing: a stream is the page's, asked for anew with every request, so a
// worker the browser stopped and started again answers as before. Every other request goes to the network untouched
// (no `respondWith`): this worker caches nothing and serves no page.
//
// Served never stored (`public/_headers`, the hub's `front.rs`): a fixed worker replaces the old on the next load.

/* global self, clients, Response, ReadableStream, MessageChannel */

const STREAM_PATH = "/__pill_stream/";
/** How long a page may take to say what a stream is, or to send a part, before the request fails. */
const ASK_MOST = 15000;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // Takes the open pages at once: a page that registered this needs it now, not after a reload.
  event.waitUntil(self.clients.claim());
});

// A page this worker does not yet control though it runs (a hard reload skips it) asks to be taken.
self.addEventListener("message", (event) => {
  const data = event.data;
  if (data && data.pillStream === 1 && data.op === "claim") event.waitUntil(self.clients.claim());
});

/**
 * A `Range` header against a file of `size` bytes (RFC 7233 §2.1, one range): `{ start, end }` (`end` inclusive) for a
 * range that can be served, `"unsatisfiable"` for one that can't (416), null for no header or one not understood
 * (served whole, as RFC 7233 §3.1 lets a server ignore it).
 */
function parseRange(header, size) {
  if (typeof header !== "string") return null;
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
  if (!m) return null;
  const [, a, b] = m;
  if (a === "" && b === "") return null;
  if (a === "") {
    // A suffix: the last `b` bytes.
    const n = Number(b);
    if (!Number.isSafeInteger(n) || n === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(a);
  if (!Number.isSafeInteger(start) || start >= size) return "unsatisfiable";
  let end = b === "" ? size - 1 : Number(b);
  if (!Number.isSafeInteger(end) || end < start) return b === "" ? "unsatisfiable" : null;
  end = Math.min(end, size - 1);
  return { start, end };
}

/** Asks `client` one thing over a channel of its own; its first answer, or null once `most` passes. */
function ask(client, message, most = ASK_MOST) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, most);
    channel.port1.onmessage = (ev) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(ev.data);
    };
    client.postMessage(message, [channel.port2]);
  });
}

/**
 * How long the page that asked is given to say what a stream is (a page busy with its first load answers late; one
 * without it says `missing` at once), and then every other window together.
 */
const META_FIRST_MOST = 5000;
const META_OTHERS_MOST = 3000;

/**
 * The page that holds `streamId`, and what it says of it (`{ size, mime }`): the page that asked first (a player's
 * request names it), given time for a slow answer; else every other window of the app at once, the first that holds
 * it answering.
 */
async function findStream(clientId, streamId) {
  const metaOf = (client, most) =>
    ask(client, { pillStream: 1, op: "meta", streamId }, most).then((meta) =>
      meta && meta.op === "meta" && Number.isSafeInteger(meta.size) && meta.size >= 0 ? { client, size: meta.size, mime: typeof meta.mime === "string" && meta.mime ? meta.mime : "application/octet-stream" } : null,
    );
  const first = clientId ? await self.clients.get(clientId) : null;
  if (first) {
    const found = await metaOf(first, META_FIRST_MOST);
    if (found) return found;
  }
  const others = (await self.clients.matchAll({ type: "window" })).filter((c) => !first || c.id !== first.id);
  if (!others.length) return null;
  return new Promise((resolve) => {
    let left = others.length;
    for (const c of others) {
      metaOf(c, META_OTHERS_MOST).then((found) => {
        left--;
        if (found) resolve(found);
        else if (!left) resolve(null);
      });
    }
  });
}

/** The response's body: the range's bytes as the page sends them, one part per pull; let go with the player. */
function bodyOf(client, streamId, start, end) {
  const channel = new MessageChannel();
  const port = channel.port1;
  let waiting = null;
  let timer = null;
  const settle = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const w = waiting;
    waiting = null;
    return w;
  };
  port.onmessage = (ev) => {
    const w = settle();
    if (w) w(ev.data);
  };
  client.postMessage({ pillStream: 1, op: "range", streamId, start, end }, [channel.port2]);
  return new ReadableStream({
    pull(controller) {
      return new Promise((resolve) => {
        waiting = (msg) => {
          if (msg && msg.op === "chunk" && ArrayBuffer.isView(msg.bytes)) controller.enqueue(new Uint8Array(msg.bytes.buffer, msg.bytes.byteOffset, msg.bytes.byteLength));
          else if (msg && msg.op === "end") {
            controller.close();
            port.close();
          } else {
            controller.error(new Error("The stream's bytes could not be read"));
            port.close();
          }
          resolve();
        };
        timer = setTimeout(() => {
          if (!settle()) return;
          controller.error(new Error("The page did not send the stream's bytes"));
          port.postMessage({ op: "cancel" });
          port.close();
          resolve();
        }, ASK_MOST);
        port.postMessage({ op: "pull" });
      });
    },
    cancel() {
      settle();
      // The player let go (a seek, the view closed): the page stops reading at once.
      port.postMessage({ op: "cancel" });
      port.close();
    },
  });
}

/** The answer to a request for a stream (`GET` or `HEAD`), by its `Range`. */
async function answer(request, clientId) {
  const url = new URL(request.url);
  const streamId = url.pathname.slice(STREAM_PATH.length);
  // `sandbox`: opened as a page of its own (a link, a new tab), the bytes run nothing as the app.
  const base = { "Accept-Ranges": "bytes", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox" };
  if (!/^[0-9a-f]{32}$/.test(streamId)) return new Response(null, { status: 404, headers: base });
  const found = await findStream(clientId, streamId);
  if (!found) return new Response(null, { status: 404, headers: base });
  const { client, size, mime } = found;
  const range = parseRange(request.headers.get("range"), size);
  if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { ...base, "Content-Range": `bytes */${size}` } });
  const head = request.method === "HEAD";
  if (!range) {
    const headers = { ...base, "Content-Type": mime, "Content-Length": String(size) };
    return new Response(head || size === 0 ? null : bodyOf(client, streamId, 0, size - 1), { status: 200, headers });
  }
  const headers = { ...base, "Content-Type": mime, "Content-Length": String(range.end - range.start + 1), "Content-Range": `bytes ${range.start}-${range.end}/${size}` };
  return new Response(head ? null : bodyOf(client, streamId, range.start, range.end), { status: 206, headers });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" && request.method !== "HEAD") return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin || !url.pathname.startsWith(STREAM_PATH)) return;
  event.respondWith(answer(request, event.clientId || event.resultingClientId || ""));
});

// For the tests (`test/relay-stream.test.mjs`), which run this file with a `self` of their own.
if (typeof self.__pillStreamTest === "object" && self.__pillStreamTest) Object.assign(self.__pillStreamTest, { parseRange, answer });
