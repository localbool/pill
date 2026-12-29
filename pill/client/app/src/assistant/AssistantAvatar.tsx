// The assistant's own picture (`workspace.assistant_picture`), where the member set one: a circle, the picture
// covering it. Optional and unset by default: with none set, whatever the surface drew before (its Pill Pal, its
// harness's mark) is drawn instead, unchanged (`fallback`). A picture set but not yet read is a quiet circle of the
// same size, so neither a broken image nor a pal that turns into a photo is ever seen; one that cannot be had (the
// hub keeps no such picture, keeps no pictures, or did not answer in time) is the surface's own figure again, until
// it can be: the hub's late answer, another surface's read, an upload from here, or the line opening again (which
// reads it again). The picture is read as every picture the hub keeps is (`usePicture`, `loadPicture`): from memory,
// the device's store, then the hub.
//
// Setting it (`useAssistantPictureEdit`): the chosen file made a square JPEG of at most 512px (`prepareAvatarUpload`,
// which every channel that sets a profile photo takes), sent whole (`picture.upload`), drawn at once from what was
// sent (`seedPicture`), then set (`workspace.set_assistant_picture`). Removing it sets none.

import { Show, createEffect, createSignal, untrack, useContext } from "solid-js";
import type { Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { ModelContext } from "../model";
import { PICTURE_ACCEPT, detectPictureMediaType, loadPicture, prepareAvatarUpload, seedPicture, usePicture } from "../pictures";
import { send, useRows } from "../sync";
import { plainWords } from "../shell/refusals";
import { Ic, str } from "../ui";
import "../design/assistant-avatar.css";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/chat";
import { pictureWhy } from "../kit/pictureWhy";

/**
 * Where the workspace keeps the assistant's picture, or none while it has none: from the app's model where there is
 * one (one read of the workspace for every surface), else read here.
 */
export function useAssistantPicture(): Accessor<string | null> {
  const m = useContext(ModelContext);
  if (m) return () => str(m.workspace()?.assistant_picture) || null;
  const ws = useRows("workspace", () => ({ kind: "workspace" }));
  return () => str(ws()[0]?.assistant_picture) || null;
}

export function AssistantAvatar(props: {
  /** Its side, in CSS pixels. */
  size: number;
  /** A picture to draw instead of the workspace's (`null`: none); left out, the workspace's. */
  at?: string | null;
  /** What is drawn with no picture set: the surface's own figure, as it was. */
  fallback?: JSX.Element;
  /** Its name for assistive technology; left out, it is decoration (a name stands beside it). */
  alt?: string;
  class?: string;
}): JSX.Element {
  const ws = useAssistantPicture();
  const at = () => (props.at !== undefined ? props.at : ws());
  const src = usePicture(at);
  // Where a read gave nothing: then the surface's own figure, not a blank circle for good. Once the picture is had
  // after all (a late answer, another surface's read, an upload, the line opened again), it is drawn, as `src` says.
  const [failed, setFailed] = createSignal<string | null>(null, { ownedWrite: true });
  createEffect(
    () => [at(), src()] as const,
    ([where, shown]) => {
      if (!where || shown) return void setFailed(null);
      void loadPicture(where).then((got) => {
        if (!got && untrack(at) === where) setFailed(where);
      });
    },
  );
  const drawn = () => !!at() && !(failed() === at() && !src());
  return (
    <Show when={drawn()} fallback={props.fallback}>
      <span
        class={["aav", props.class].filter(Boolean).join(" ")}
        style={{ "--aav": `${props.size}px` }}
        role={props.alt ? "img" : undefined}
        aria-label={props.alt || undefined}
        aria-hidden={props.alt ? undefined : "true"}
        data-aav={src() ? "shown" : "waiting"}
      >
        <Show when={src()}>{(s) => <img src={s()} alt="" width={props.size} height={props.size} decoding="async" draggable="false" />}</Show>
      </span>
    </Show>
  );
}

/** The circle where no picture is set yet (Settings, the setup guide): a quiet person mark on a tone step. */
export function AssistantPicturePlaceholder(props: { size: number }): JSX.Element {
  return (
    <span class="aav aav-none" style={{ "--aav": `${props.size}px` }} aria-hidden="true">
      <Ic i="i-user" />
    </span>
  );
}

/** Words for a refusal of a picture: the hub's own when plain, else `fallback`. */
function refusal(reason: unknown, fallback: string): string {
  return plainWords(reason, fallback) || fallback;
}

/**
 * Setting and removing the assistant's picture, for a surface's own controls: `choose` opens the file chooser,
 * `remove` sets none. `busy` while either goes; `why` the last refusal, cleared by the next try.
 */
export function useAssistantPictureEdit(): {
  busy: Accessor<boolean>;
  why: Accessor<string>;
  choose: () => void;
  remove: () => Promise<boolean>;
  /** The hidden file chooser: drawn once by the surface. */
  input: () => JSX.Element;
  upload: (file: File) => Promise<boolean>;
} {
  const [busy, setBusy] = createSignal(false, { ownedWrite: true });
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  let file: HTMLInputElement | undefined;
  const set = async (picture: string | null): Promise<boolean> => {
    const a = await send("workspace.set_assistant_picture", picture ? { picture } : {}).answer;
    if (a.ok) return true;
    setWhy(refusal((a as { reason?: unknown }).reason, t("chat.avatar.notSaved")));
    return false;
  };
  const upload = async (f: File): Promise<boolean> => {
    if (busy()) return false;
    setWhy("");
    setBusy(true);
    try {
      const prepared = await prepareAvatarUpload(f);
      const kept = await send("picture.upload", { data: prepared.data }).answer;
      if (!kept.ok) return (setWhy(refusal((kept as { reason?: unknown }).reason, t("chat.avatar.notUploaded"))), false);
      const at = str((kept.output as Row | undefined)?.at);
      if (!at) return (setWhy(t("chat.avatar.notUploaded")), false);
      // Drawn from what was sent, typed by its bytes as the hub types them: the hub is not asked for it again.
      const type = detectPictureMediaType(prepared.data);
      if (type) seedPicture(at, type, prepared.data);
      return await set(at);
    } catch (e) {
      setWhy(e instanceof Error ? pictureWhy(e.message) : t("chat.avatar.notUploaded"));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const remove = async (): Promise<boolean> => {
    if (busy()) return false;
    setWhy("");
    setBusy(true);
    try {
      return await set(null);
    } catch {
      setWhy(t("chat.avatar.noHub"));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return {
    busy,
    why,
    upload,
    remove,
    choose: () => file?.click(),
    input: () => (
      <input
        ref={(el) => (file = el)}
        type="file"
        accept={PICTURE_ACCEPT}
        hidden
        aria-hidden="true"
        tabindex="-1"
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (f) void upload(f);
        }}
      />
    ),
  };
}
