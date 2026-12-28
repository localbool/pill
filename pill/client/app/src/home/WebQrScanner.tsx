// The sign-in page's camera in a browser: over the page, the words where they stood and the camera where the capsule
// was, until it reads a pairing code or is given up. The apps scan with the system's own scanner (`platform/native.ts`);
// this is a chunk of its own, asked for by the press that opens it.
//
// The camera is on only while this is seen: let go of as a code is taken, on Cancel and Escape, as the page is hidden or
// left, and as this goes any other way. One the browser hands over after that (a person answers its question late) is let
// go of as it comes. What it sees is read here (`qrDecode.ts`) and never kept or sent.

import { Show, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic, LOCKUP } from "../ui";
import { Sweep } from "../kit/Making";
import { createNativeVideo } from "../media/nativeVideo";
import type { QrScanFault } from "../platform";
import { qrReader } from "./qrDecode";
import { PairAt } from "./SignIn";
import { UNREAD_MS } from "./usePairing";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/panels";
import "../design/scan.css";

/** Between two looks (ms): a code is read as soon as it is held still, and a phone stays cool. */
const LOOK_MS = 90;
/** How long (ms) what was said of a code stays once that code is out of sight. */
const SAID_MS = 2_500;
/** How long (ms) a browser takes to give a camera it need not ask about: past it, it is asking, and that is said. */
const ASK_MS = 600;

type Wanted = MediaTrackConstraints | true;
/** The cameras asked for, in turn: the one that faces away, then any. A better picture than the browser's 640 x 480. */
const SIZE = { width: { ideal: 1280 }, height: { ideal: 720 } };
const FIRST: Wanted[] = [{ facingMode: { ideal: "environment" }, ...SIZE }, true];

/** Why a browser gave no camera (`getUserMedia`'s rejection), in the words the apps' scanner uses. */
export function cameraFault(e: unknown): QrScanFault {
  switch ((e as { name?: unknown } | null | undefined)?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "denied";
    case "NotFoundError":
    case "OverconstrainedError":
      return "unavailable";
    case "NotReadableError":
    case "AbortError":
      return "busy";
    default:
      return "error";
  }
}

const letGo = (s: MediaStream | null) => s?.getTracks().forEach((t) => t.stop());

/** The first of `wanted` this device has. One it has none of is no answer yet; any other fault is. `off`: given up, so no more is asked. */
async function cameraOf(wanted: Wanted[], off: () => boolean): Promise<MediaStream> {
  for (let i = 0; ; i++) {
    try {
      return await navigator.mediaDevices.getUserMedia({ video: wanted[i]!, audio: false });
    } catch (e) {
      if (i + 1 >= wanted.length || off() || cameraFault(e) !== "unavailable") throw e;
    }
  }
}

export function WebQrScanner(props: {
  /** The texts of the codes in sight: what to do with the one that is taken, or what to say of them. */
  take: (texts: string[]) => (() => void) | string;
  /** No camera, or it stopped. */
  onFault: (why: QrScanFault) => void;
  /** Given up: by `press`, where it was one. */
  onClose: (press?: MouseEvent) => void;
}): JSX.Element {
  const [live, setLive] = createSignal(false, { ownedWrite: true });
  const [said, setSaid] = createSignal("", { ownedWrite: true });
  // The browser is asking the person for the camera.
  const [asks, setAsks] = createSignal(false, { ownedWrite: true });
  // Seen as in a mirror, unless the camera faces away: a person holds the code up to it, and moves it the way it moves.
  const [mirror, setMirror] = createSignal(false, { ownedWrite: true });
  const [cameras, setCameras] = createSignal<string[]>([], { ownedWrite: true });
  let box: HTMLDialogElement | undefined;
  // Muted and in place, or a phone plays it full screen or not at all. Its picture is for the eyes alone.
  const video = createNativeVideo({ muted: true, playsInline: true, disableRemotePlayback: true });
  video.setAttribute("aria-hidden", "true");
  let stream: MediaStream | null = null;
  // Each camera asked for: one that comes after another was, or after this is over, is let go of.
  let turn = 0;
  let over = false;
  // When it was first drawn; until then nobody has seen it.
  let shown = Infinity;

  const release = () => {
    turn++;
    letGo(stream);
    stream = null;
    video.srcObject = null;
  };
  /** Once, with the camera off before anything comes of it. */
  const end = (then: () => void) => {
    if (over) return;
    over = true;
    release();
    then();
  };

  const look = async (mine: number) => {
    const read = await qrReader();
    let seen = 0;
    while (mine === turn) {
      const texts = await read(video);
      if (mine !== turn) return;
      if (texts.length) {
        const got = props.take(texts);
        if (typeof got === "function") return end(got);
        seen = performance.now();
        setSaid(got);
      } else if (seen && performance.now() - seen > SAID_MS) {
        seen = 0;
        setSaid("");
      }
      await new Promise((r) => setTimeout(r, LOOK_MS));
    }
  };

  const open = async (wanted: Wanted[]) => {
    if (over) return;
    // Hidden already, so nothing will say it was: no camera is asked for behind another tab.
    if (document.hidden) return void queueMicrotask(() => end(() => props.onClose()));
    // The one before it first: a phone gives one camera at a time.
    release();
    const mine = turn;
    setLive(false);
    setSaid("");
    setAsks(false);
    const slow = setTimeout(() => mine === turn && setAsks(true), ASK_MS);
    // Allowed before: it asks nothing, however long the camera takes. A browser that can't tell says nothing of it.
    void navigator.permissions?.query({ name: "camera" as PermissionName }).then((p) => p.state === "granted" && clearTimeout(slow), () => {});
    try {
      const got = await cameraOf(wanted, () => mine !== turn).finally(() => {
        clearTimeout(slow);
        if (mine === turn) setAsks(false);
      });
      if (mine !== turn) return letGo(got);
      stream = got;
      const track = got.getVideoTracks()[0];
      // Unplugged, or taken back by the system or the person.
      track?.addEventListener("ended", () => mine === turn && end(() => props.onFault("error")));
      setMirror(track?.getSettings().facingMode !== "environment");
      video.srcObject = got;
      await video.play();
      if (mine !== turn) return;
      setLive(true);
      // Asked once there is leave to: before it, a browser says neither how many nor which.
      const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      if (mine !== turn) return;
      // One a browser gives no id is none to flip to.
      setCameras(all.filter((d) => d.kind === "videoinput" && d.deviceId).map((d) => d.deviceId));
      await look(mine);
    } catch (e) {
      if (mine === turn) end(() => props.onFault(cameraFault(e)));
    }
  };

  /** The camera on the other side; where no side is known, or there is none, the next one. A phone's lenses are each a camera. */
  const flip = () => {
    const now = stream?.getVideoTracks()[0]?.getSettings();
    const all = cameras();
    const next: Wanted = { deviceId: { exact: all[(all.indexOf(now?.deviceId ?? "") + 1) % all.length]! }, ...SIZE };
    const other = now?.facingMode === "environment" ? "user" : now?.facingMode === "user" ? "environment" : null;
    void open(other ? [{ facingMode: { exact: other }, ...SIZE }, next, ...FIRST] : [next, ...FIRST]);
  };

  onSettled(() => {
    const dialog = box!;
    const close = () => end(() => props.onClose());
    const cancel = (e: Event) => (e.preventDefault(), close());
    const hidden = () => document.hidden && close();
    // Modal: the page under it takes no press and no focus, and Escape (Android's back too) is this one's.
    dialog.showModal();
    const frame = requestAnimationFrame(() => (shown = performance.now()));
    dialog.addEventListener("cancel", cancel);
    // A second Escape closes it whatever `cancel` said.
    dialog.addEventListener("close", close);
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", close);
    void open(FIRST);
    return () => {
      over = true;
      release();
      cancelAnimationFrame(frame);
      dialog.removeEventListener("cancel", cancel);
      dialog.removeEventListener("close", close);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", close);
    };
  });

  return (
    <dialog class="scn" role="dialog" aria-modal="true" aria-labelledby="scn-t" aria-describedby="scn-d" ref={(el) => (box = el)}>
      <div class="gth">
        <span class="wmk" aria-hidden="true" innerHTML={LOCKUP} />
      </div>
      <div class="scn-c">
        <div class="si-w scn-w">
          <h1 id="scn-t">{t("panels.scan.code")}</h1>
          {/* What is wrong with a code takes the place of the way to one, never of the camera. */}
          <div class="scn-h" data-said={said() ? "" : undefined}>
            <p id="scn-d">
              {t("panels.scan.openAt")}
              <PairAt />
            </p>
            <p class="scn-s" role="status">
              {said()}
            </p>
          </div>
        </div>
        <div class="scn-v" data-live={live() ? "" : undefined} data-mirror={mirror() ? "" : undefined}>
          {video}
          <Show
            when={live()}
            fallback={
              <>
                <Sweep />
                <Show when={asks()}>
                  <p class="scn-q">{t("panels.scan.allow")}</p>
                </Show>
              </>
            }
          >
            {/* Where to hold it: four corners, and what is outside them a step darker. */}
            <svg class="scn-f" viewBox="0 0 100 100" aria-hidden="true">
              <path class="scn-m" fill-rule="evenodd" d="M-900-900H1000V1000H-900ZM14 2A12 12 0 0 0 2 14V86A12 12 0 0 0 14 98H86A12 12 0 0 0 98 86V14A12 12 0 0 0 86 2Z" />
              <path d="M2 22V14A12 12 0 0 1 14 2H22M78 2H86A12 12 0 0 1 98 14V22M98 78V86A12 12 0 0 1 86 98H78M22 98H14A12 12 0 0 1 2 86V78" />
            </svg>
          </Show>
          {/* There while the other one opens, so it keeps the focus of a key's press. */}
          <Show when={cameras().length > 1}>
            <button type="button" class="btn scn-x" aria-label={t("panels.scan.flip")} title={t("panels.scan.flip")} aria-disabled={live() ? undefined : "true"} onClick={() => live() && flip()}>
              <Ic i="i-flip-camera" />
            </button>
          </Show>
        </div>
        {/* The second tap of a double one on Scan lands about here: let go of, as the pairing screen's Cancel does. A
            key's press, with no `detail`, is never one. */}
        <button type="button" class="btn si-b" onClick={(e) => (e.detail > 0 && e.timeStamp - shown < UNREAD_MS) || end(() => props.onClose(e))}>
          {t("common.cancel")}
        </button>
      </div>
    </dialog>
  );
}
