// What goes up through a pill.link relay, paced under what the relay may hold of a stream.
//
// The Cloudflare relay holds what a device sends past the hub's credit in memory, at most 1 MiB a stream, and closes
// the device's whole line (4029) past that (`pill/vendor/pill-link/docs/protocol.md`, "Relays on Cloudflare Durable
// Objects"). A device never sees that credit. So through a relay, every `cmd` and `get` the engine sends is counted at
// what the relay charges for it (`relayCost`) from when it goes until the hub answers it (the hub answers only once it
// has read all of it, and it reads a stream in order); one that does not fit waits its turn, in the order made, until
// answers free room. A message that could never fit is refused before it goes: sent, it would close the line, and a
// command kept on the device would be sent again on every line after, closing each.
//
// The hub reads a stream in order, so any answer says it has read everything sent before what it answers, too. And a
// command or read may be answered long after it was read (a transcription, a Memory answer: minutes). So while one
// waits its turn behind bytes held, the engine sends a read receipt: a `ping` the hub answers with a `pong` as it reads
// it, never counted (a few dozen bytes), at most one on its way. Its `pong` frees everything sent before it.

/** The size of one sealed fragment of a message (`pill_link/tunnel.ts`, `MAX_FRAGMENT`): what costs are counted at. */
const FRAGMENT = 16 * 1024;
/** What each fragment costs the relay past its bytes: its kind byte, its 16-byte tag, and a flat 128 per frame. */
const FRAME_COST = 1 + 16 + 128;

/**
 * What the relay charges its buffer for the stream for one message of `messageBytes` (as `wire.encode` makes it),
 * sealed in fragments of `fragment` bytes (version 1's 16 KiB unless said: the most frames, so never too little).
 */
export function relayCost(messageBytes: number, fragment: number = FRAGMENT): number {
  return messageBytes + Math.ceil(messageBytes / Math.max(FRAGMENT, fragment)) * FRAME_COST;
}

/**
 * The most a line has on its way up through a relay, unanswered, as the relay counts it (`relayCost`). It leaves the
 * relay a quarter of its 1 MiB for what is never counted (hellos, opens, pings: a few hundred bytes each).
 */
export const RELAY_IN_FLIGHT = 768 * 1024;

/**
 * The most one message may cost the relay, sent alone with nothing else in flight: 1 MiB less a 64 KiB window for
 * what is never counted. Larger is refused before it goes.
 */
export const RELAY_MESSAGE_MOST = 960 * 1024;

/**
 * Through a relay that agreed fragments past 16 KiB (`PLK2`; pill.link from its 256 KiB frames on), which holds 4 MiB
 * a stream: the same quarter left for what is never counted, and the same margin under it for one message alone.
 */
export const RELAY_IN_FLIGHT_WIDE = 3 * 1024 * 1024;
export const RELAY_MESSAGE_MOST_WIDE = 4 * 1024 * 1024 - 256 * 1024;

/**
 * Through a relay that agreed 512 KiB fragments (`PLK2`; pill.link from its 512 KiB frames on), which holds 8 MiB a
 * stream: the same quarter left for what is never counted, and the same margin under it for one message alone. Its
 * costs are counted at the fragment agreed (`Pacer.fragment`), as the relay seals them.
 */
export const RELAY_IN_FLIGHT_512 = 6 * 1024 * 1024;
export const RELAY_MESSAGE_MOST_512 = 8 * 1024 * 1024 - 256 * 1024;

/** The fragment past which a line through a relay is wide (`RELAY_IN_FLIGHT_WIDE`): version 1's. */
export const NARROW_FRAGMENT = 16 * 1024;

/** The fragment from which a line through a relay is the widest (`RELAY_IN_FLIGHT_512`). */
export const WIDEST_FRAGMENT = 512 * 1024;

/**
 * A frame this small (a message typed, a rename, a read) may also go into what `RELAY_MESSAGE_MOST` leaves past
 * `RELAY_IN_FLIGHT`, so a long transcription or an upload's piece waiting for its answer does not hold up the chat.
 */
export const RELAY_SMALL = 16 * 1024;

/** What a command or a read carries past its base64: its name, id and other arguments. Enough for a file's name. */
export const ENVELOPE = 2 * 1024;

/** What `bytes` of a file cost the relay as base64 inside one command or read (`ENVELOPE` for the rest of it). */
export function base64Cost(bytes: number): number {
  return relayCost(4 * Math.ceil(bytes / 3) + ENVELOPE);
}

/** The most bytes of a file one message may carry as base64 through a relay, its cost at most `most`. */
export function base64Most(most: number = RELAY_MESSAGE_MOST): number {
  let lo = 0;
  let hi = most;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (base64Cost(mid) <= most) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The words a refusal says for a message too large to cross a relay. Read by the app (`plainError`) as said here. */
export const TOO_LARGE_FOR_RELAY = "too large to send through the pill.link relay";

/**
 * Where a read receipt's number starts (`Pacer.receipt`), kept apart from the keepalive pings a line sends of its own
 * (`line.ts`: 1, 2, 3 …), so a keepalive's `pong` never frees what a receipt's would.
 */
export const RECEIPT_FROM = 2 ** 40;

/** A frame waiting its turn. */
export interface Turn<T> {
  key: string;
  cost: number;
  /** What the caller keeps with it: the frame, and what sending it again takes. */
  item: T;
}

/**
 * Bytes in flight through a relay, at most `most` at once, keyed by what answers them (a command's id, a read's
 * request). Taken in the order offered: once one waits, every later one waits behind it, so commands reach the hub in
 * the order they were made. One larger than `most` (and at most `messageMost`) goes once nothing else is held; one of
 * at most `small` may also go while what is held stays within `messageMost`. An answer frees what it answers and
 * everything sent before it; while one waits, a read receipt (`receipt`) frees what the hub has read without waiting
 * for its answers. Off (a direct line), everything goes at once and nothing is held.
 */
export class Pacer<T> {
  /** What is held, by key: its cost, and the place it went in on the line (`sentN`). */
  private held = new Map<string, { cost: number; at: number }>();
  private bytes = 0;
  private queue: Array<Turn<T>> = [];
  /** How many have gone on the line, in order: a frame's place among them says what an answer after it covers. */
  private sentN = 0;
  /** The last read receipt's number (`RECEIPT_FROM` up, never reused). */
  private receiptN = RECEIPT_FROM;
  /** The read receipt on its way: its number, and how many had gone before it. */
  private receiptOut: { n: number; at: number } | null = null;
  /** Whether frames are paced: the line is through a relay. */
  on = false;
  /**
   * The fragment a message's cost is counted at (`relayCost`): the one agreed on a line through a relay that agreed
   * `WIDEST_FRAGMENT` or more, else version 1's, as ever.
   */
  fragment = NARROW_FRAGMENT;

  /** The bounds of a narrow line (`reset` with `wide` false). */
  private readonly narrow: { most: number; messageMost: number };

  constructor(
    /** Sends a turn whose room came: false when it could not go (the line closed), and then nothing is held for it. */
    private readonly go: (turn: Turn<T>) => boolean,
    public most: number = RELAY_IN_FLIGHT,
    public messageMost: number = RELAY_MESSAGE_MOST,
    readonly small: number = RELAY_SMALL,
  ) {
    this.narrow = { most, messageMost };
  }

  /** The bytes held now. */
  get inFlight(): number {
    return this.bytes;
  }

  /** How many wait their turn. */
  get waiting(): number {
    return this.queue.length;
  }

  /** Whether a message of `cost` can never go through the relay. */
  tooLarge(cost: number): boolean {
    return this.on && cost > this.messageMost;
  }

  /**
   * Offers a frame of `cost`, answered under `key`: `"go"` when it may be sent now (its bytes held until `answered`),
   * `"wait"` when it waits its turn (`go` sends it once there is room), `"too_large"` when it can never go. Off, `"go"`
   * and nothing is held.
   */
  offer(key: string, cost: number, item: T): "go" | "wait" | "too_large" {
    if (!this.on) return "go";
    if (cost > this.messageMost) return "too_large";
    if (!this.queue.length && this.fits(cost)) {
      this.hold(key, cost);
      return "go";
    }
    this.queue.push({ key, cost, item });
    return "wait";
  }

  /**
   * The hub answered `key`: it has read it, and everything sent before it on this line (it reads a stream in order).
   * Their bytes are let go, and what waits goes as room allows.
   */
  answered(key: string): void {
    const h = this.held.get(key);
    if (h === undefined) return;
    this.release(h.at);
  }

  /** `key` never went (the line closed as it was sent): its bytes alone are let go. */
  unsent(key: string): void {
    const h = this.held.get(key);
    if (h === undefined) return;
    this.held.delete(key);
    this.bytes -= h.cost;
  }

  /**
   * A read receipt to send now, its number, or `null` when none is due. One is due when a frame waits its turn behind
   * bytes held and no receipt is on its way: sent after everything that went, its `pong` (`receipted`) frees all of
   * it about a round trip after the hub reads it, not once the hub answers it.
   */
  receipt(): number | null {
    if (!this.on || !this.queue.length || this.bytes === 0 || this.receiptOut) return null;
    this.receiptOut = { n: ++this.receiptN, at: this.sentN };
    return this.receiptN;
  }

  /** A `pong` came for `n`: when it is the receipt on its way, everything sent before it is let go. */
  receipted(n: number): void {
    const out = this.receiptOut;
    if (!out || out.n !== n) return;
    this.receiptOut = null;
    this.release(out.at);
  }

  /**
   * A new line, or none: nothing is held, nothing waits. What waited is given back, in order. `fragment`: what the line's
   * relay agreed a frame carries. `WIDEST_FRAGMENT` or more: it holds 8 MiB a stream (`RELAY_IN_FLIGHT_512`), and
   * costs are counted at that fragment; past `NARROW_FRAGMENT` (or `true`): 4 MiB (`RELAY_IN_FLIGHT_WIDE`); else the
   * bounds it was made with.
   */
  reset(on: boolean, fragment: number | boolean = 0): Array<Turn<T>> {
    const f = fragment === true ? NARROW_FRAGMENT + 1 : fragment === false ? 0 : fragment;
    const widest = f >= WIDEST_FRAGMENT;
    const wide = f > NARROW_FRAGMENT;
    this.on = on;
    this.fragment = widest ? f : NARROW_FRAGMENT;
    this.most = widest ? Math.max(this.narrow.most, RELAY_IN_FLIGHT_512) : wide ? Math.max(this.narrow.most, RELAY_IN_FLIGHT_WIDE) : this.narrow.most;
    this.messageMost = widest
      ? Math.max(this.narrow.messageMost, RELAY_MESSAGE_MOST_512)
      : wide
        ? Math.max(this.narrow.messageMost, RELAY_MESSAGE_MOST_WIDE)
        : this.narrow.messageMost;
    this.held.clear();
    this.bytes = 0;
    this.receiptOut = null;
    return this.queue.splice(0);
  }

  /** Lets go of everything that went at or before place `at`, then sends what waits as room allows. */
  private release(at: number) {
    for (const [key, h] of this.held) {
      if (h.at > at) continue;
      this.held.delete(key);
      this.bytes -= h.cost;
    }
    this.next();
  }

  private fits(cost: number): boolean {
    return this.bytes === 0 || this.bytes + cost <= this.most || (cost <= this.small && this.bytes + cost <= this.messageMost);
  }

  private hold(key: string, cost: number) {
    const at = ++this.sentN;
    this.held.set(key, { cost: (this.held.get(key)?.cost ?? 0) + cost, at });
    this.bytes += cost;
  }

  /** Sends what waits, in order, while it fits. One that cannot go (the line closed) stays first, for the next line. */
  private next() {
    while (this.queue.length && this.fits(this.queue[0]!.cost)) {
      const turn = this.queue[0]!;
      this.hold(turn.key, turn.cost);
      if (!this.go(turn)) {
        this.unsent(turn.key);
        return;
      }
      this.queue.shift();
    }
  }
}
