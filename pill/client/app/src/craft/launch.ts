// The wait at the very start: a capsule going end over end. Each half changes while the other hides it: the body as the
// cap faces you, the cap as the body does. So it is never seen to change, only to be another. The last one is the logo's
// own, and it goes to the logo.

import type { Play } from "./stage";
import type { Finish } from "./finishes";
import { FINISHES, clear, fluted, lacquer, M, solid, turned } from "./finishes";
import { ease, springy } from "./clock";
import { axis, mul } from "./math";
import { lin } from "./math";

type Cap = Finish["cap"];
type Body = Finish["body"];
const by = (id: string) => FINISHES.find((f) => f.id === id)!;
/** The logo's own two halves: the one place in the app its red is. */
export const LOGO: Finish = { id: "logo", name: "Pill", cap: lacquer("#ff4019", 0.03), body: solid("#f7f6f1"), ink: lin("#121311"), flat: { cap: "#ff4019", body: "#f7f6f1" } };
const CAPS: readonly Cap[] = [fluted(M.steel), turned(M.brass), by("cobalt").cap, fluted(M.black, 0.1), by("lilac").cap, turned(M.champagne), fluted(M.champagne)];
const BODIES: readonly Body[] = [clear([0.965, 0.975, 0.97]), by("moss").body, by("cobalt").body, by("butter").body, by("celadon").body, by("plum").body, by("porcelain").body];

const HALF = 0.78;
export class Tumble {
  private t = 0;
  private rate = 1;
  private turns = 0;
  private cap: Cap = CAPS[0]!;
  private body: Body = BODIES[1]!;
  private c = 0;
  private b = 1;
  private ending = false;
  private still = false;
  onStill: (() => void) | null = null;
  readonly come = springy(0, 0.9, 0.08);
  constructor() {
    this.come.to = 1;
  }
  /** The wait is over: it ends its turn as the logo's. */
  end(): void {
    this.ending = true;
  }
  get finish(): Finish {
    return { ...LOGO, id: "t", cap: this.cap, body: this.body };
  }
  /** How it stands as the turn ends, for what takes it on from there. */
  play: Play = (dt) => {
    this.come.step(dt);
    if (!this.still) {
      const was = this.t / HALF;
      // the wait is over: it finishes its turn briskly
      this.rate += ((this.ending ? 2.5 : 1) - this.rate) * Math.min(1, dt * 7);
      this.t += dt * this.rate;
      let now = this.t / HALF;
      // half way through each half turn one end faces you, and the other half is out of sight
      if (Math.floor(was + 0.5) !== Math.floor(now + 0.5)) {
        const capFaces = Math.floor(now + 0.5) % 2 === 1;
        if (capFaces) this.body = this.ending ? LOGO.body : BODIES[(this.b = (this.b + 1) % BODIES.length)]!;
        else this.cap = this.ending ? LOGO.cap : CAPS[(this.c = (this.c + 1) % CAPS.length)]!;
      }
      if (Math.floor(was) !== Math.floor(now)) {
        this.turns = Math.floor(now);
        if (this.ending && this.turns % 2 === 0 && this.cap === LOGO.cap && this.body === LOGO.body) {
          this.still = true;
          this.t = this.turns * HALF;
          now = this.turns;
          this.onStill?.();
        }
      }
    }
    const n = this.t / HALF;
    const k = Math.floor(n);
    const phi = (k + (this.still ? 0 : ease.inOut(n - k) * 0.72 + (n - k) * 0.28)) * Math.PI;
    const tilt = -0.21;
    const about = 0.3;
    const q = mul(axis(Math.cos(about), Math.sin(about), 0, phi), mul(axis(0, 0, 1, tilt), axis(0, 1, 0, 0.4)));
    return {
      moving: !this.still || Math.abs(this.come.v) > 0.001,
      scene: { caps: [{ finish: this.finish, at: [0, 0, 0], q, scale: 0.86 + 0.14 * this.come.x, fade: Math.min(1, Math.max(0, this.come.x * 1.4)) }], cam: { far: 13, lens: 17.4, down: 0.1, y: -0.12 }, floor: -1.7 },
    };
  };
}
