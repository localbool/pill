// What a yes gave back that is shown once: a thread asked for a setting that
// mints something (a node's join token, a device's pairing link, a link or
// code to claim a channel's line), and the member's yes made it. The hub hands it over in that answer alone and keeps
// no copy, so the screen shows it until he puts it away.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

export type OnceItem = {
  /** The enrollment it came from, so the same answer told twice shows once. */
  key: string;
  label: string;
  value: string;
};

type Out = Record<string, unknown>;

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** One enrollment's value to copy: a node's join command, a device's link, else the token. */
function item(out: Out): OnceItem | null {
  const what = text(out.what);
  const join = text(out.join);
  const url = text(out.url);
  const token = text(out.token);
  const key = text(out.enrollment) || join || url || token;
  if (what === "node" && join) return { key, label: t("inbox.once.join"), value: join };
  if (url) return { key, label: what === "device" ? t("inbox.once.pairLink") : t("inbox.once.link"), value: url };
  if (!token) return null;
  const label = what === "node" ? t("inbox.once.joinToken") : what === "device" ? t("inbox.once.pairToken") : what === "hub_move" ? t("inbox.once.moveToken") : "Token";
  return { key, label, value: token };
}

/** A channel's claim: its link (or what to send) and, where there is one, the code beside it. */
function pairing(out: Out): OnceItem[] {
  const channel = text(out.channel);
  const show = out.show && typeof out.show === "object" ? (out.show as Out) : {};
  const value = text(show.value);
  const code = text(show.code);
  const to = text(show.to);
  const kind = text(show.kind);
  const key = `pairing:${channel}:${value || code}`;
  const items: OnceItem[] = [];
  if (value) {
    const what = kind === "code" ? t("inbox.once.pairCode") : kind === "qr" ? t("inbox.once.pairQr") : t("inbox.once.pairLink");
    items.push({ key, label: to ? t("inbox.once.sendTo", { what, who: to }) : what, value });
  }
  if (code && code !== value) items.push({ key: `${key}:code`, label: t("inbox.once.pairCode"), value: code });
  return items;
}

/** The one-time values in an answer's output: none, one, or one for each enrollment of several. */
export function onceItems(output: unknown): OnceItem[] {
  if (!output || typeof output !== "object") return [];
  const out = output as Out;
  if (out.kind === "enrollment") {
    const one = item(out);
    return one ? [one] : [];
  }
  if (out.kind === "channel_pairing") return pairing(out);
  if (out.kind === "several" && Array.isArray(out.outputs)) {
    const seen = new Set<string>();
    return out.outputs.flatMap((o) => onceItems(o)).filter((i) => {
      if (seen.has(i.key)) return false;
      seen.add(i.key);
      return true;
    });
  }
  return [];
}

// A command's name (`device.pair_link`) or a row's id (`nod_01JD…`): never shown.
const CODE = /`?\b(?:[a-z_]+(?:\.[a-z_]+)+|[a-z]{3}_[0-9A-Za-z]{26,})\b`?/g;

/** A hub's line in plain words: no command names, ids or marks of code. */
function plain(line: string): string {
  return line.replace(CODE, "").replace(/`/g, "").replace(/\s+([.,:;])/g, "$1").replace(/\s{2,}/g, " ").trim();
}

/** Why approved settings beside them could not be finished: plain lines, each once. */
export function onceRefused(output: unknown): string[] {
  if (!output || typeof output !== "object") return [];
  const out = output as Out;
  if (out.kind !== "several" || !Array.isArray(out.refused)) return [];
  return [...new Set(out.refused.map(text).map(plain).filter(Boolean))];
}
