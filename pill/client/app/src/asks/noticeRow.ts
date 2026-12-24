// One notice from the hub's record (`record.rows`), wherever it is: the device's copy holds the active notices only
// and lets one go once it is dismissed, withdrawn or superseded, so Inbox History, an old link and Notice Focus read a
// past notice here. Every open reads the record afresh (a read of the same id already going is shared); a notice read
// before is kept a while (the newest read stays, the one read longest ago goes first) so an open can draw it at once
// while that read is on its way, but only where the kept copy cannot say what is no longer so (`keptNotice`).

import type { Row } from "@pill/sync";
import { read } from "../sync";
import { str } from "../ui";
import { onHubSwitch } from "../shell/hubSwitch";

/** The most notices kept. */
export const NOTICES_KEPT_MOST = 100;

const kept = new Map<string, Row>();
const asking = new Map<string, Promise<Row | null>>();
/**
 * Each forgetting is counted (`seq`), and the count at which a notice was last forgotten kept (`forgotAt`); a hub's
 * worth forgotten at once is a new era. A read started before either keeps nothing: it may say active what was
 * dismissed while it was on its way, or be another hub's.
 */
let seq = 0;
let era = 0;
const forgotAt = new Map<string, number>();

function keep(id: string, row: Row): void {
  kept.delete(id);
  kept.set(id, row);
  while (kept.size > NOTICES_KEPT_MOST) kept.delete(kept.keys().next().value!);
}

/** A notice read before no longer what the record says (dismissed here): read afresh, and a read on its way keeps nothing. */
export function forgetNotice(id: string): void {
  kept.delete(id);
  asking.delete(id);
  forgotAt.set(id, ++seq);
}

/** Every notice read before: another hub's are none of this one's. */
export function forgetNotices(): void {
  kept.clear();
  asking.clear();
  forgotAt.clear();
  era++;
}

onHubSwitch(forgetNotices);

/** A notice no longer active: dismissed, withdrawn or superseded. */
export const isPastNotice = (n: Row | null | undefined): boolean => n?.past === true;

/**
 * A notice read before, to draw at once while the record is read again: a past one (a notice once past stays past), or
 * an active one only where the caller knows it is still active (`past: false`, as Inbox History's row says). Never an
 * active copy where the notice may be past now (dismissed on another device): it would offer a Dismiss that is gone.
 */
export function keptNotice(id: string, past?: boolean): Row | undefined {
  const had = kept.get(id);
  if (!had) return undefined;
  if (isPastNotice(had)) return had;
  return past === false ? had : undefined;
}

/** One read of the record; a read the notice was forgotten during is read once more, and keeps nothing itself. */
function readNotice(id: string, again: boolean): Promise<Row | null> {
  const since = seq;
  const mine = era;
  return read<{ rows?: Row[] }>("record.rows", { collection: "notices", id, state: "all" }).then((r) => {
    const row = (r?.rows ?? []).find((x) => str(x.id) === id) ?? null;
    if (mine !== era || (forgotAt.get(id) ?? 0) > since) return again ? readNotice(id, false) : row;
    if (row) keep(id, row);
    else kept.delete(id);
    return row;
  });
}

/**
 * The hub's record of a notice, past or active, read afresh (a notice's `past` moves once it is dismissed): `null` when
 * there is none the member may see. A read of the same id already on its way is shared.
 */
export function fetchNotice(id: string): Promise<Row | null> {
  if (!id) return Promise.resolve(null);
  const going = asking.get(id);
  if (going) return going;
  const got = readNotice(id, true);
  asking.set(id, got);
  const done = () => asking.get(id) === got && asking.delete(id);
  got.then(done, done);
  return got;
}

// For the tests only.
if ((globalThis as { __PILL_TEST__?: boolean }).__PILL_TEST__) {
  (globalThis as { __pillNoticeRows?: unknown }).__pillNoticeRows = { fetchNotice, keptNotice, forgetNotice, kept, NOTICES_KEPT_MOST };
}
