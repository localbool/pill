// The rows the setup sheet made (its connection, its profile) and their take-back (SetupSheet.tsx), apart so its order
// is tested without a page. A failed first try's rows go behind the failure it shows (`fall`), and the next try waits
// for every take-back begun (`settled`), so it never builds on a connection about to go (itm_01MA013QCQVFS5SADB1YNHRCF4
// Review 1 P2-1). A profile handed its secrets stays for every later try of the sheet, whatever that try hands (M1).
// A connection whose take-back the hub refused is the sheet's again (Review 2 m1), and a create still on its way when
// the next try starts lands before that try builds anything (Review 2 m2).

import type { InFlight } from "./inFlight";

export interface MadeRowsDeps {
  /** The sheet's creates on their way: a take-back waits for each to land first. */
  inFlight: InFlight;
  /** Removes profile `id` on machine `at` (its secrets forgotten there first). */
  removeProfile: (id: string, at: string) => Promise<unknown>;
  /** Removes connection `id`; `ok: false` when the hub did not (`api.ts` `disconnect` never throws). */
  disconnect: (id: string) => Promise<{ ok: boolean }>;
  /** Whether the integration keeps a profile other than `id`: its connection then stays. */
  keepsOtherThan: (id: string) => boolean;
  /** The machine the sheet's rows are on. */
  host: () => string;
}

export interface MadeRows {
  /** The profile this sheet made and has not taken back ("" for none). */
  profile: string;
  /** The connection this sheet made and has not taken back ("" for none). */
  connection: string;
  /** Notes that the profile made was handed its secrets: it is kept by a failed try from then on. */
  handed: (profile: string) => void;
  /**
   * Whether `id` is a connection this sheet took back (or is taking back): never built on again. One the hub refused
   * to take back is not: it is still there, and the next try builds on it.
   */
  tookBack: (id: string) => boolean;
  /**
   * Takes back what the sheet made: the profile, then the connection where it has no other profile. Each id is let go
   * as it is taken back, so nothing goes twice. With a create still on its way it takes nothing back and ends at once.
   */
  undo: () => Promise<void>;
  /** Every create on its way lands, then what the sheet made goes; ends once every take-back before it has too. */
  takeBack: () => Promise<void>;
  /**
   * A failed, stopped or run-out first try: what it made goes behind what the sheet says at once (a create still on its
   * way lands first and goes too), unless its profile was handed its secrets. Never rejects; `settled` waits for it.
   * With `only` (a superseded try's own rows, named as it made them), nothing goes unless the sheet still holds exactly
   * those: a later try's rows are never taken back by an earlier one that ended late (Review 1 P2-1).
   */
  fall: (only?: { profile: string; connection: string }) => void;
  /**
   * Ends once every create on its way has landed (a try after "Stop waiting" reuses what it made, never sends it
   * twice) and every take-back begun so far (`fall`'s, `undo`'s) has ended. Never rejects.
   */
  settled: () => Promise<void>;
}

export function madeRows(d: MadeRowsDeps): MadeRows {
  /** Every `undo` still on its way, settled together: a later wait waits for all of them, not just the newest. */
  let undoing: Promise<unknown> = Promise.resolve();
  /** Every `fall` still on its way, likewise. Never part of `undoing` (`takeBack` awaits that): no wait on itself. */
  let back: Promise<unknown> = Promise.resolve();
  let handedFor = "";
  const gone = new Set<string>();
  const rows: MadeRows = {
    profile: "",
    connection: "",
    handed: (profile) => {
      handedFor = profile;
    },
    tookBack: (id) => gone.has(id),
    undo: () => {
      // A create still on its way takes everything back itself when it lands: never the connection before its profile.
      if (d.inFlight.count() > 0) return Promise.resolve();
      const p = rows.profile;
      const k = rows.connection;
      const at = d.host();
      rows.profile = "";
      rows.connection = "";
      const run = (async () => {
        if (p) await d.removeProfile(p, at);
        if (k && !d.keepsOtherThan(p)) {
          gone.add(k);
          const res = await d.disconnect(k);
          // Refused (or never answered): the connection is still on the hub. It is the sheet's again, so the next try
          // builds on it rather than failing on "connected already", and closing the sheet takes it back once more.
          if (res?.ok === false) {
            gone.delete(k);
            if (!rows.connection) rows.connection = k;
          }
        }
      })();
      undoing = Promise.allSettled([undoing, run]);
      return run;
    },
    takeBack: async () => {
      await d.inFlight.landed();
      void rows.undo();
      await undoing;
    },
    fall: (only) => {
      // A create still on its way ("Stop waiting" pressed while the profile is being made) lands first: what it made
      // goes too, rather than being left behind the idle sheet (itm_01MA7KBN3MNKNZXSTJW38FBPSA).
      const go = async () => {
        await d.inFlight.landed();
        if (!rows.profile && !rows.connection) return;
        // Not the rows that try made (a newer try made its own since, or they went already): left alone.
        if (only && (rows.profile !== only.profile || rows.connection !== only.connection)) return;
        if (handedFor && handedFor === rows.profile) return;
        await rows.takeBack();
      };
      back = Promise.allSettled([back, go()]);
    },
    settled: async () => {
      await d.inFlight.landed();
      await back;
      await undoing;
    },
  };
  return rows;
}
