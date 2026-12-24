// A channel set to a place in the demo hub, for the browser runs that look at one (channel-runs-on-shots.mjs,
// hub-label-changes-channels-shots.mjs). An older version could set one; the record refuses it now, so it is written in
// the channel's row, then its own place is said again (which changes nothing) so the hub and the app hear of the row.

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { cmd } from "./deliverables-seed.mjs";

export function channelPlacedBefore(hub, channel, place) {
  const db = new DatabaseSync(join(hub, "record.db"));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const { changes } = db.prepare("UPDATE r_channel SET body = json_set(body, '$.place', ?) WHERE id = ?").run(place, channel);
    if (Number(changes) !== 1) throw new Error(`no channel ${channel} to set to a place`);
  } finally {
    db.close();
  }
  cmd(hub, "channel.update", { channel, place });
}
