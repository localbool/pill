// How a browser says which device it is without a token any script of its page could read (the hub's feature
// `web_token_hardening`, `pill/crates/hub/src/device_auth.rs`). What the page keeps in `localStorage` (`DeviceAuth`)
// opens nothing: it names what the browser holds elsewhere, one of three, tried in turn on each new line:
//
// - `session`, on a page the hub itself serves: an `HttpOnly` cookie no script reads, traded, with the page's half of it
//   (`bind`), for an access token good for one hello;
// - `key`, everywhere the page has WebCrypto: a P-256 key whose bytes no script reads (`extractable: false`, kept in
//   IndexedDB), which signs the challenge the hub gives each line;
// - `token`, the device's own token, sealed under a second such key: the way back while a hub from before this may still
//   be the one that answers. It goes once no supported hub needs it.
//
// The worker settles which before the hello (`Credentials.authorise`), on the socket that is about to say it, so what a
// line greets with is known by the time it opens.

import { SIGNING, askSession, base64url, openToken, originOf, proofMessage, readKeys } from "./browserKeys.js";
import type { AuthWay, DeviceAuth, KeyRecord, SessionAnswer } from "./browserKeys.js";
import { decodeSync, encode } from "./wire.js";
import type { DeviceProof } from "./frames.js";

/** What a hello says of its device, and by which way it was come by. */
export interface HelloAuth {
  by: AuthWay | null;
  token: string;
  proof?: DeviceProof;
}

const AUTH = Symbol("pill.auth");
/** What the hello on `ws` is to say, once it was settled; undefined on a line that says its token. */
export const authOf = (ws: unknown): HelloAuth | undefined => (ws as { [AUTH]?: HelloAuth } | null | undefined)?.[AUTH];
export const setAuth = (ws: unknown, auth: HelloAuth | undefined): void => {
  if (auth) (ws as { [AUTH]?: HelloAuth })[AUTH] = auth;
};

// ------------------------------------------------------------------------------------------------- on each line

/** How long the hub may take to give a challenge. */
const CHALLENGE_MOST = 10_000;

/** What `Credentials` reaches for, so tests give their own. */
export interface AuthReach {
  keys(id: string, device: string): Promise<KeyRecord | null>;
  session(origin: string, bind: string): Promise<SessionAnswer>;
}

const REACH: AuthReach = {
  keys: readKeys,
  session: (origin, bind) => askSession(origin, "token", bind),
};

/** The hub, asked to challenge the device, would not: one from before proofs. */
class NoChallenge extends Error {}

/** One device's ways in, over the lines of one engine. */
export class Credentials {
  /** Ways the hub would not take, or that the browser no longer has: not tried again until the page mends them (`Status.authLost`). */
  private readonly out = new Set<AuthWay>();
  /** The hub is one from before proofs, until one that takes them welcomes this device: the key is as good as ever. */
  private noProofs = false;
  /** Hellos in a row a session's access token was refused in. */
  private sessionRefused = 0;

  constructor(
    readonly auth: DeviceAuth,
    private readonly reach: AuthReach = REACH,
  ) {}

  /** The ways this device has, the best for a line to `url` first (null: through a relay). */
  private ways(url: string | null): AuthWay[] {
    const { session, key, sealed } = this.auth;
    // The session is the page's own hub's. Down another way it is asked for only where there is no key.
    const own = !!session && url !== null && originOf(url) === session.origin;
    const has: Record<AuthWay, boolean> = { session: !!session, key: !!key, token: !!sealed };
    return ((own ? ["session", "key", "token"] : ["key", "session", "token"]) as AuthWay[]).filter((way) => has[way] && !this.out.has(way));
  }

  /** The ways that no longer work. */
  get lost(): AuthWay[] {
    return [...this.out];
  }

  /**
   * Settles what the hello on `ws`, open and with nothing said on it yet, is to say (`authOf`). Fails where that cannot
   * be told just now, which says nothing of the device: the line is dialled again. With no way left the hello says
   * nothing, and the hub's refusal of it is the word that this device is signed out.
   */
  async authorise(ws: WebSocket, url: string | null): Promise<void> {
    let unsure = false;
    for (const way of this.ways(url)) {
      if (way === "key" && this.noProofs) {
        unsure = true;
        continue;
      }
      const got = await this.by(way, ws).catch((e: unknown) => {
        if (!(e instanceof NoChallenge)) return undefined;
        // The line it was asked on is over: the next one goes another way.
        this.noProofs = true;
        throw e;
      });
      if (got) return setAuth(ws, got);
      if (got === null) this.out.add(way);
      else unsure = true;
      if (ws.readyState !== 1) throw new Error("the line closed before the device was known");
    }
    if (unsure) {
      // Asked again on the next line: with no other way, the hub is waited on until it takes proofs once more.
      this.noProofs = false;
      throw new Error("this browser could not say which device it is just now");
    }
    setAuth(ws, { by: null, token: "" });
  }

  /** What one way gives. Null: it is gone for good. Undefined, or a failure: not just now. */
  private async by(way: AuthWay, ws: WebSocket): Promise<HelloAuth | null | undefined> {
    const { id, bind, device, session, key } = this.auth;
    if (way === "session") {
      const said = await this.reach.session(session!.origin, bind);
      return said.ok ? { by: way, token: said.token } : said.gone ? null : undefined;
    }
    const record = await this.reach.keys(id, device);
    if (way === "token") {
      if (!record?.sealed) return null;
      const token = await openToken(record);
      return token ? { by: way, token } : null;
    }
    if (!record?.sign) return null;
    // Named as it is kept: another tab may have replaced the one this engine was told of.
    const { name, hub } = record.key ?? key!;
    const nonce = await challenged(ws);
    const sig = new Uint8Array(await crypto.subtle.sign(SIGNING, record.sign, proofMessage(hub, device, nonce)));
    return { by: way, token: "", proof: { device, key: name, sig: base64url(sig) } };
  }

  /**
   * The hub refused the hello that said `by`. Whether to dial again with what is left: a session's access token is good
   * once and lost when the hub starts again, so one refused is asked for anew before the session is given up.
   */
  refused(by: AuthWay | null): boolean {
    if (by === null) return false;
    if (by === "session" && ++this.sessionRefused < 2) return true;
    this.out.add(by);
    // One with nothing left dials once more to say nothing, and hears that it is signed out: said here instead.
    return (["session", "key", "token"] as AuthWay[]).some((way) => !this.out.has(way) && !!{ session: this.auth.session, key: this.auth.key, token: this.auth.sealed }[way]);
  }

  /** Welcomed, by a hub that takes all this (`offered`) or one that does not. */
  welcomed(offered: boolean): void {
    this.sessionRefused = 0;
    if (offered) this.noProofs = false;
  }
}

/** Asks the hub, on an open line that said nothing yet, for its challenge. What `ws` calls is put back as it was. */
function challenged(ws: WebSocket): Promise<string> {
  const { onmessage, onclose } = ws;
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => end(() => reject(new Error("the hub gave no challenge in time"))), CHALLENGE_MOST);
    const end = (fn: () => void) => {
      clearTimeout(timer);
      ws.onmessage = onmessage;
      ws.onclose = onclose;
      fn();
    };
    ws.onmessage = (event: MessageEvent) => {
      try {
        const { frame } = decodeSync(event.data as ArrayBuffer);
        if (frame.t === "device_challenge" && typeof frame.nonce === "string" && frame.nonce) return end(() => resolve(frame.nonce));
        // A hub from before proofs reads no first frame but a hello; one that is stopping or updating says so.
        const old = frame.t === "bye" && (frame.why === "hello" || frame.why === "protocol");
        end(() => reject(old ? new NoChallenge("the hub takes no device proofs") : new Error("the hub gave no challenge")));
      } catch (e) {
        end(() => reject(e as Error));
      }
    };
    ws.onclose = () => end(() => reject(new Error("the line closed before the hub gave a challenge")));
    try {
      ws.send(encode({ t: "device_prove" }));
    } catch (e) {
      end(() => reject(e as Error));
    }
  });
}
