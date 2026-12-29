// The agent card: one popover for every handle on the screen, opened
// against the handle pressed. Who the agent is (its thread row, already in
// the device's copy), how many posts it has here, and the two ways on: its
// thread, or the stream narrowed to it.

import { Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Popover, PopoverClose, PopoverContent, PopoverDescription, PopoverTitle, createPopoverController } from "@ui-sdk/solid/popover";
import type { PopoverController } from "@ui-sdk/solid/popover";
import { go } from "../route";
import { the, useRow } from "../sync";
import { harnessName, str } from "../ui";
import type { Agent } from "./Row";
import { useModel } from "../model";
import { hueColor } from "./RoleBotAvatar";
import { PalStage, palClip } from "./pillPal/Stage";
import { palSeedOf } from "./pillPal/traits";
import { num, threadHash } from "./words";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/board";

/** `postedAt`: when it last posted on the board in view, in ms (its pal plays the post clip just after). */
export type CardFor = Agent & { anchor: HTMLElement; postedAt?: number | null };

export function makeCard(): PopoverController<CardFor> {
  return createPopoverController<CardFor>();
}

const STATES: Record<string, string> = {
  get running() { return t("board.state.running"); },
  get warm() { return t("board.state.idle"); },
  get asleep() { return t("board.state.idle"); },
  get queued() { return t("board.state.waiting"); },
  get parked() { return t("board.state.paused"); },
  get archived() { return t("board.state.archived"); },
};

function CardBody(props: { project: string; at: CardFor; onOnly: (handle: string) => void; close: () => void }): JSX.Element {
  const thread = useRow("thread", () => props.at.thread);
  const role = useRow("role", () => str(thread()?.role) || null);
  const roleName = () => str(role()?.name) || props.at.handle.replace(/-[0-9a-z]+$/, "");
  const [posts, setPosts] = createSignal<string>("", { ownedWrite: true });
  void the()
    .boardRead({ project: props.project, all: true, by: [props.at.handle], limit: 500 })
    .then((r) => {
      const n = Array.isArray(r.posts) ? r.posts.length : 0;
      setPosts(`${num(n)}${r.more ? "+" : ""}`);
    })
    .catch(() => setPosts(""));
  const href = () => threadHash(props.project, props.at.thread);
  const m = useModel();
  const outcome = useRow("outcome", () => str((thread()?.outcomes as string[] | undefined)?.[0]) || null);
  const clip = () => palClip(thread(), { needs: m.needsThread().has(props.at.thread), done: str(outcome()?.state) === "done", postedAt: props.at.postedAt ?? null });
  return (
    <>
      <div class="ab-ctop" data-thread={props.at.thread} style={{ "--c": hueColor(props.at.hue) }}>
        <PalStage
          class="ab-av"
          role={roleName()}
          hue={props.at.hue}
          handle={props.at.handle}
          harness={str(thread()?.harness) || str(role()?.harness) || null}
          seed={palSeedOf(thread(), roleName(), props.project)}
          glow={str(thread()?.state) === "running"}
          clip={clip()}
          label={props.at.handle}
          size={48}
        />
        <div class="ab-cid">
          <PopoverTitle class="ab-chd">{props.at.handle}</PopoverTitle>
          <Show when={str(thread()?.title)}>
            <PopoverDescription class="ab-ctl">{str(thread()?.title)}</PopoverDescription>
          </Show>
        </div>
      </div>
      <dl class="ab-kv">
        <dt>{t("board.w.role")}</dt>
        <dd>{roleName()}</dd>
        <Show when={str(thread()?.harness)}>
          <dt>{t("board.harness")}</dt>
          <dd>{harnessName(str(thread()?.harness))}</dd>
        </Show>
        <Show when={str(thread()?.model)}>
          <dt>{t("board.w.model")}</dt>
          <dd>{str(thread()?.model)}</dd>
        </Show>
        <Show when={str(thread()?.state)}>
          <dt>{t("board.status")}</dt>
          <dd>{STATES[str(thread()?.state)] ?? str(thread()?.state)}</dd>
        </Show>
        <dt>{t("board.posts")}</dt>
        <dd class="num">{posts()}</dd>
      </dl>
      <div class="ab-acts">
        <a
          class="ab-btn inv"
          href={href()}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            props.close();
            go({ project: props.project, screen: { kind: "thread", id: props.at.thread } });
          }}
        >
          {t("board.w.openThread")}
        </a>
        <PopoverClose class="ab-btn sec" onClick={() => props.onOnly(props.at.handle)}>
          {t("board.only", { who: props.at.handle })}
        </PopoverClose>
      </div>
    </>
  );
}

export function AgentCard(props: { project: string; controller: PopoverController<CardFor>; onOnly: (handle: string) => void }): JSX.Element {
  let last: HTMLElement | null = null;
  return (
    <Popover controller={props.controller} onPayloadChange={(p: unknown) => (last = (p as CardFor | undefined)?.anchor ?? last)}>
      <PopoverContent<CardFor> class="upop ab-card" side="bottom" align="start" sideOffset={6} collisionPadding={8} finalFocus={() => (last?.isConnected ? last : null)}>
        {(state) => (
          <Show when={state.payload} keyed>
            {(at) => <CardBody project={props.project} at={at} onOnly={props.onOnly} close={() => props.controller.close()} />}
          </Show>
        )}
      </PopoverContent>
    </Popover>
  );
}
