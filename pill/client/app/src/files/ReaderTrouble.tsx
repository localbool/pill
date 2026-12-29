// Why a reader shows no file, with a way on (DELIVERABLES_UNIFIED_SPEC 13): "File not found" when it is gone, else what
// went wrong (a machine away, this device offline, a read refused, a line that dropped) and Try again. A file its hub
// refuses for its size is as large the next time: it says which file and how large, with Download and no Try again. The Files reader
// and a deliverable's own page say it the same way.

import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { Btn } from "../kit";
import { Empty } from "../kit/States";
import { bytes, readFault, readerTrouble, tooLargeHere } from "./explorer";
import "../i18n/catalogs/en/files";
import "../i18n/catalogs/en/filesScreen";
import { t as tr } from "../i18n/t";

/** The file that did not open, as far as its host knows it. */
export interface TroubleFile {
  /** Left out where the host's own bar names it. */
  name?: string | null;
  /** What it is, in a word (`HTML`). */
  kind?: string | null;
  size?: number | null;
  /** Saves the file, where that is still worth offering (`hubBridge.ts` `troubleDownloads`). */
  onDownload?: () => void;
  /** That save is reading the file now: another press does nothing. */
  busy?: boolean;
}

/**
 * Said in an alert, so it is announced as it comes in. It has no way back of its own: the bar over it has `×`.
 * `reason`: what the host knows that the reader's own words would only call the connection (a deliverable's revision
 * read where the hub is reached directly, a snapshot, an address that ran out), said in place of "Check the connection".
 */
export function ReaderTrouble(props: { why: string; machine?: string | null; reason?: string | null; file?: TroubleFile | null; onRetry?: () => void }): JSX.Element {
  const t = () => {
    const said = readerTrouble(props.why, props.machine, props.file);
    return props.reason && !said.gone && readFault(props.why) === "unknown" ? { ...said, text: props.reason } : said;
  };
  const retry = () => (t().gone || whole() ? undefined : props.onRetry);
  const save = () => (t().gone ? undefined : props.file?.onDownload);
  /** Refused for its size alone: the file itself is what is said, never a fault. */
  const whole = () => tooLargeHere(props.why);
  /** What stands under the title: the file's name, or, where that is the title, its kind. */
  const about = () => (whole() ? (props.file?.name ? props.file.kind : null) : props.file?.name);
  const size = () => (typeof props.file?.size === "number" && props.file.size > 0 ? bytes(props.file.size) : "");
  return (
    <div class="u-col" role="alert" data-reader-trouble="">
      <Empty
        icon={t().gone || whole() ? "i-doc" : "i-fault"}
        title={t().title}
        facts={
          !t().gone && (about() || size()) ? (
            <>
              <Show when={about()}>{(name) => <span dir="auto">{name()}</span>}</Show>
              <Show when={size()}>
                <span>{size()}</span>
              </Show>
            </>
          ) : undefined
        }
        text={t().text || undefined}
        actions={
          retry() || save() ? (
          <>
            <Show when={retry()}>
              <Btn onClick={() => retry()?.()}>{tr("filesScreen.native.tryAgain")}</Btn>
            </Show>
            <Show when={save()}>
              <Btn kind={retry() ? "" : "pri"} icon="i-dl" aria-disabled={props.file?.busy ? "true" : undefined} onClick={() => save()?.()}>
                {tr("files.save.download")}
              </Btn>
            </Show>
          </>
          ) : undefined
        }
      />
    </div>
  );
}
