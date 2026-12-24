// The review hub's Worker: every request to its address goes to one Durable Object, which starts the review
// hub's container (Dockerfile) when it is not running, waits for its /healthz, and passes the request in:
// plain HTTP as it is, and the hub's feed (a WebSocket upgrade) end to end, message by message.
//
// Scale to zero: Cloudflare stops a container shortly after its Durable Object goes idle unless told how long to
// wait (`setInactivityTimeout`, at most six hours), so it is told SLEEP_AFTER_MINUTES at every start, and again
// when the object itself is started anew around a running container. The object's own alarm stops it after that
// long with no request and no screen connected; the next request starts it again from the image, its seeded
// workspace as built.
//
// The GA Durable Object Container API (`ctx.container`): start, setInactivityTimeout, monitor, getTcpPort,
// destroy. The container has no internet (`enableInternet: false`): the hub needs none in direct mode (README.md).
// Each address may open LINES_PER_MINUTE feed lines a minute (`CF-Connecting-IP`): the hub sees every screen from
// this one front, so it counts pairing tries by token, and each screen's own bound is held here.

import { DurableObject } from "cloudflare:workers";
import { clientOf, closeCode, containerEnv, HUB_PORT, isWebSocketUpgrade, Knocks, openFeed, READY_TIMEOUT_MS, type ReviewVars, sleepAfterMs, upstreamUrl } from "./proxy.ts";

export interface Env extends ReviewVars {
  REVIEW_HUB: DurableObjectNamespace<ReviewHub>;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // One review hub: every screen reaches the same instance.
    return env.REVIEW_HUB.get(env.REVIEW_HUB.idFromName("review-hub")).fetch(request);
  },
} satisfies ExportedHandler<Env>;

const plain = (status: number, text: string, headers: Record<string, string> = {}) =>
  new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...headers } });

export class ReviewHub extends DurableObject<Env> {
  /** Screens connected now: while any is, the container stays up. */
  private sockets = 0;
  private lastActive = 0;
  private healthy = false;
  private starting: Promise<void> | null = null;
  private knocks = new Knocks();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Started anew around a container that runs (the object was evicted and woken): it is told its timeout
    // again, and watched again, so it neither stops early nor is taken for running once it has stopped.
    const container = ctx.container;
    if (container?.running) {
      ctx.blockConcurrencyWhile(async () => {
        await container.setInactivityTimeout(sleepAfterMs(env.SLEEP_AFTER_MINUTES));
        this.watch(container);
      });
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const container = this.ctx.container;
    if (!container) return plain(500, "This Durable Object has no container: see [[containers]] in wrangler.toml.");
    const env = containerEnv(this.env);
    if (!env) return plain(500, "REVIEW_HUB_URL is not set to the hub's https address: see README.md.");
    const feed = isWebSocketUpgrade(request.headers);
    if (feed && !this.knocks.allow(clientOf(request.headers), Date.now())) {
      return plain(429, "Too many tries. Wait a minute and try again.", { "retry-after": "60" });
    }
    await this.touch();
    try {
      await this.ready(container, env);
    } catch {
      return plain(503, "The review hub is starting. Try again in a minute.", { "retry-after": "30" });
    }
    const url = upstreamUrl(request.url);
    if (feed) return this.feed(container, request, url);
    return container.getTcpPort(HUB_PORT).fetch(url, request);
  }

  /** Stopped after SLEEP_AFTER_MINUTES with no request and no screen connected; looked at again otherwise. */
  override async alarm(): Promise<void> {
    const sleep = sleepAfterMs(this.env.SLEEP_AFTER_MINUTES);
    const last = Math.max(this.lastActive, (await this.ctx.storage.get<number>("lastActive")) ?? 0);
    if (this.sockets > 0 || Date.now() - last < sleep) {
      await this.ctx.storage.setAlarm(Math.max(Date.now(), last) + sleep);
      return;
    }
    this.healthy = false;
    if (this.ctx.container?.running) await this.ctx.container.destroy();
  }

  /** Marks it in use now; written down at most once a minute, with the alarm that may stop it. */
  private async touch(): Promise<void> {
    const now = Date.now();
    if (now - this.lastActive < 60_000) return;
    this.lastActive = now;
    await this.ctx.storage.put("lastActive", now);
    await this.ctx.storage.setAlarm(now + sleepAfterMs(this.env.SLEEP_AFTER_MINUTES));
  }

  /** Once it exits (stopped, or it failed), the next request starts it again. */
  private watch(container: Container): void {
    container
      .monitor()
      .catch(() => {})
      .finally(() => {
        this.healthy = false;
      });
  }

  private async ready(container: Container, env: Record<string, string>): Promise<void> {
    if (container.running && this.healthy) return;
    this.starting ??= this.start(container, env).finally(() => {
      this.starting = null;
    });
    await this.starting;
  }

  private async start(container: Container, env: Record<string, string>): Promise<void> {
    if (!container.running) {
      this.healthy = false;
      container.start({ enableInternet: false, env });
      this.watch(container);
    }
    await container.setInactivityTimeout(sleepAfterMs(this.env.SLEEP_AFTER_MINUTES));
    const until = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < until) {
      try {
        const health = await container.getTcpPort(HUB_PORT).fetch("http://review-hub/healthz");
        if (health.ok) {
          this.healthy = true;
          return;
        }
      } catch {
        // Not listening yet.
      }
      await scheduler.wait(500);
    }
    throw new Error("the review hub did not answer /healthz in time");
  }

  /** The hub's feed, passed message by message both ways, so a screen connected keeps the container up. */
  private async feed(container: Container, request: Request, url: string): Promise<Response> {
    // Each dial is a request of its own (an upgrade has no body), so a 426 on a reused connection can be tried anew.
    const upstream = await openFeed(() => container.getTcpPort(HUB_PORT).fetch(url, new Request(url, { method: request.method, headers: request.headers })));
    const hub = upstream.webSocket;
    if (!hub) return upstream;
    const pair = new WebSocketPair();
    const [screen, edge] = [pair[0], pair[1]];
    hub.accept();
    edge.accept();
    this.sockets += 1;
    let open = true;
    const end = (code?: number, reason?: string) => {
      if (!open) return;
      open = false;
      this.sockets -= 1;
      this.lastActive = 0;
      void this.touch();
      for (const ws of [hub, edge]) {
        try {
          ws.close(closeCode(code), reason?.slice(0, 120));
        } catch {
          // Closed already.
        }
      }
    };
    edge.addEventListener("message", (event) => {
      try {
        hub.send(event.data);
      } catch {
        end(1011);
      }
    });
    hub.addEventListener("message", (event) => {
      try {
        edge.send(event.data);
      } catch {
        end(1011);
      }
    });
    edge.addEventListener("close", (event) => end(event.code, event.reason));
    hub.addEventListener("close", (event) => end(event.code, event.reason));
    edge.addEventListener("error", () => end(1011));
    hub.addEventListener("error", () => end(1011));
    return new Response(null, { status: 101, webSocket: screen });
  }
}
