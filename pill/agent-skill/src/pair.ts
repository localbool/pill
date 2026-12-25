// Pairs this agent with a hub by the link its member made in Settings -> External Agents, and waits for them to
// approve it there.

import { arch, platform, release } from "node:os";

import { PairLinkError, RELAY_DIAL_MOST, connectionOf, parsePairLink } from "../../client/sync/src/relay.js";
import type { PairLink } from "../../client/sync/src/relay.js";
import { decode, encode } from "./codec.js";
import { Refused, Unreached, Usage, wordsOf } from "./errors.js";
import { closedWords, dial } from "./line.js";
import type { Paired } from "./store.js";

const PING_EVERY = 20_000;

const PLATFORMS: Readonly<Record<string, string>> = {
  grok: "grok_bot",
  muse: "meta_muse",
  duet: "claude_duet",
  claude: "claude_duet",
  dots: "chatgpt_dots",
  chatgpt: "chatgpt_dots",
  cue: "manus",
};

/** A platform as the hub keeps it: `Grok Bot` is `grok_bot`; none is `custom`. */
export function platformId(said: string | undefined): string {
  const id = (said ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  return PLATFORMS[id] ?? (id || "custom");
}

/** Reads a link as it was pasted: with the quotes, brackets or `&amp;` a chat put on it. */
export async function readLink(pasted: string): Promise<PairLink> {
  const link = pasted.trim().replace(/^[<"'`]+|[>"'`]+$/g, "").replace(/&amp;/g, "&");
  try {
    return await parsePairLink(link);
  } catch (e) {
    // Its own words name no part of the link, whose token is a secret.
    throw new Usage(`That is not a pairing link: ${e instanceof PairLinkError ? e.message : "it could not be read"}. Copy the whole link from Settings -> External Agents, with everything after the #, and quote it.`);
  }
}

export interface PairOptions {
  name: string;
  platform: string;
  onWaiting?: (expiresAt: number) => void;
}

export function pair(link: PairLink, opts: PairOptions): Promise<Paired> {
  const connection = connectionOf(link);
  return new Promise((resolve, reject) => {
    const wire = dial(connection);
    let ended = false;
    let timer: NodeJS.Timeout;
    let pings: NodeJS.Timeout | undefined;
    let n = 0;
    const end = (act: () => void) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      clearInterval(pings);
      act();
      wire.close();
    };
    const fail = (e: Error) => end(() => reject(e));
    const within = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => fail(new Unreached("The hub did not answer in time.")), ms);
    };
    within(RELAY_DIAL_MOST);
    wire.binaryType = "arraybuffer";
    wire.onopen = () => {
      wire.send(
        encode({
          t: "pair",
          token: link.token,
          name: opts.name,
          hub_key: link.hubKey,
          os: `${platform()} ${release()} ${arch()}`,
          client: `pill-agent ${AGENT_VERSION}`,
          kind: "external_agent",
          agent_platform: opts.platform,
          protocol: "skill_e2ee",
        }),
      );
      // The hub waits on a person, up to 15 minutes: something must cross the line, or what is between cuts it.
      pings = setInterval(() => wire.send(encode({ t: "ping", n: ++n })), PING_EVERY);
    };
    wire.onmessage = ({ data }) => {
      let frame;
      try {
        frame = decode(data);
      } catch (e) {
        fail(new Unreached(`The hub sent ${wordsOf(e)}.`, false));
        return;
      }
      if (frame.t === "pair_waiting") {
        const until = Number(frame.expires_at) || 0;
        within(Math.max(RELAY_DIAL_MOST, until - Date.now() + 10_000));
        opts.onWaiting?.(until);
      } else if (frame.t === "bye") {
        fail(new Refused(`Not paired: ${frame.reason || "the hub refused the link"}.`));
      } else if (frame.t === "paired") {
        if (frame.hub_key !== link.hubKey) {
          fail(new Unreached("Another hub answered than the one the link names.", false));
          return;
        }
        end(() =>
          resolve({
            version: 1,
            name: opts.name,
            platform: opts.platform,
            device: String(frame.device),
            member: String(frame.member),
            token: String(frame.token),
            hub_key: link.hubKey,
            connection,
            paired_at: new Date().toISOString(),
          }),
        );
      }
    };
    wire.onclose = ({ code, reason }) => fail(code === 4001 ? new Refused(`Not paired: ${reason}.`) : closedWords(code, reason));
  });
}
