// A command to copy: Settings' own (Places, Devices), and a value shown once (asks/ShownOnce.tsx), which is the first
// screen's too, so it has a file of its own beside the overlays'.

import { For, Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { AFTER_MS } from "../kit/say";
import { Ic } from "../ui";
import "../i18n/catalogs/en/fleet";
import { t } from "../i18n/t";

/** Lines to run, in one block, and the button that copies them (joined by a newline). Copy answers in place (ruling 31):
 *  its mark is a check and "Copied" is said politely for the kit's two seconds, at the same size. */
export function Cmd(props: { lines: string[]; label: string; mark?: string }): JSX.Element {
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const copy = () => {
    void navigator.clipboard?.writeText(props.lines.join("\n")).then(
      () => {
        setCopied(true);
        clearTimeout(timer);
        timer = setTimeout(() => setCopied(false), AFTER_MS);
      },
      () => {},
    );
  };
  return (
    <div class="pcm">
      <code>
        <For each={props.lines}>
          {(l) => (
            <span>
              <Show when={props.mark && l.includes(props.mark)} fallback={l}>
                {l.slice(0, l.indexOf(props.mark!))}
                <b class="tok">{props.mark}</b>
                {l.slice(l.indexOf(props.mark!) + props.mark!.length)}
              </Show>
            </span>
          )}
        </For>
      </code>
      <button type="button" class="ib" data-tip={props.label} aria-label={props.label} onClick={copy}>
        <Ic i={copied() ? "i-check" : "i-copy"} />
      </button>
      <span class="sr" role="status">
        {copied() ? t("fleet.overlay.copied") : ""}
      </span>
    </div>
  );
}
