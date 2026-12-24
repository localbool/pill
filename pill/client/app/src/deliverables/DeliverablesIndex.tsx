// Everything the agents delivered (`#/p/<project>/deliverables`, `#/deliverables` for every project): the one place a
// finished file is found again without remembering which thread it came out of. Newest first, by day; each row says what
// it is, which thread made it and how many versions it has had, and opens it Expanded.

import { For, Show, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Page } from "../kit/Page";
import { Seg } from "../kit/Field";
import { Search } from "../kit/Search";
import { Empty, Skeleton } from "../kit/States";
import { useModel } from "../model";
import { back, go, phone } from "../route";
import { listBack } from "../shell/wideBack";
import { backTarget, liveNames, placeLabel } from "../shell/backLabel";
import { shortAgo } from "../shell/threadOrder";
import { fullTime } from "../times";
import { lineDown, link, useRowsOf } from "../sync";
import { Ic, ProjectIcon, now, str } from "../ui";
import { listDeliverables } from "./hubBridge";
import { KINDS, iconFor, inOrder, ofRecord, partialNote, spans, type Delivered, type Kind } from "./library";
import "./library.css";

/** The most one look reads, the most the hub gives (`DELIVERABLE_LIST_MOST`). Newest first: past it is older, and said. */
const MOST = 500;
/** How often a list on screen is read again: a delivery made while it is open shows without leaving it. */
const AGAIN_MS = 30_000;

export function DeliverablesIndex(props: { project: string | null }): JSX.Element {
  const m = useModel();
  const project = untrack(() => props.project);
  const [read, setRead] = createSignal<Delivered[] | null>(null, { ownedWrite: true });
  /** How many the list was cut at; 0 when it is whole. */
  const [cut, setCut] = createSignal(0, { ownedWrite: true });
  const [failed, setFailed] = createSignal(false, { ownedWrite: true });
  let gone = false;
  const sent = inOrder();
  const look = async () => {
    const newest = sent();
    try {
      const got = await listDeliverables({ ...(project ? { project } : {}), limit: MOST });
      if (gone || !newest()) return;
      setRead(got.deliverables.filter((d) => !d.archived).map(ofRecord));
      setCut(got.more ? got.deliverables.length : 0);
      setFailed(false);
    } catch (e) {
      if (gone || !newest()) return;
      // The line down a moment, with a list on screen: the app says it is offline, and the line's return reads again.
      if (untrack(read) && lineDown(e)) return;
      setFailed(true);
    }
  };
  // As it opens, and as the link comes back.
  createEffect(
    () => link(),
    () => void look(),
  );
  createEffect(
    () => true,
    () => {
      const t = setInterval(() => !document.hidden && void look(), AGAIN_MS);
      return () => clearInterval(t);
    },
  );
  onCleanup(() => (gone = true));
  const all = createMemo(() => read() ?? []);
  const [q, setQ] = createSignal("");
  const [kind, setKind] = createSignal<Kind | "all">("all");
  const kinds = createMemo(() => KINDS.filter((k) => all().some((d) => d.kind === k.kind)));
  const shown = createMemo(() => spans(all(), now(), q(), kind()));
  const note = createMemo(() => partialNote(cut(), !!q().trim() || kind() !== "all", shown().length > 0));
  const threadIds = createMemo(() => [...new Set(all().map((d) => d.thread).filter((t): t is string => !!t))], { equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]) });
  const threads = useRowsOf("thread", threadIds);
  const titles = createMemo(() => new Map(threads().map((t) => [str(t.id), str(t.title).replace(/^Hive:\s+(?=\S)/, "")])));
  const projects = createMemo(() => new Map(m.projects().map((p) => [str(p.id), p])));
  const open = (d: Delivered) => go({ project: d.project, screen: { kind: "deliverable", id: d.id } }, { via: "jump" });
  const from = (d: Delivered) => (d.thread ? titles().get(d.thread) : "") || "";
  return (
    <div class="main vw-host dlx-host">
      <Page
        class="dlx"
        layout="wide"
        title="Deliverables"
        back={() => back()}
        deskBack={listBack()}
        backLabel={placeLabel(backTarget() ?? { project: null, screen: { kind: "none" } }, liveNames)}
      >
        <Show when={read() || failed()} fallback={<Skeleton lines={6} />}>
          <Show
            when={all().length}
            fallback={
              <Empty
                icon={failed() ? "i-warn" : "i-doc"}
                title={failed() ? "Couldn't read the deliverables" : "Nothing delivered yet"}
                text={failed() ? "The hub did not answer. It is asked again on its own." : "Files and documents delivered in threads are kept here."}
              />
            }
          >
            <div class="dlx-tools">
              <Search label="Search deliverables" value={q()} onInput={setQ} class="dlx-q" />
              <Show when={kinds().length > 1}>
                <Seg label="Kind" class="dlx-k" value={kind()} options={[{ value: "all" as const, name: "All" }, ...kinds().map((k) => ({ value: k.kind, name: k.name }))]} onChange={setKind} />
              </Show>
            </div>
            <Show when={failed()}>
              <p class="dlx-note" role="status">
                Couldn't refresh this list
              </p>
            </Show>
            <Show when={shown().length} fallback={<p class="nil">{note() || "No match"}</p>}>
              <Show when={note()}>
                <p class="dlx-note">{note()}</p>
              </Show>
              <For each={shown()} keyed={(g) => g.key}>
                {(g) => (
                  <section class="dlx-g" aria-labelledby={`dlx-${g().key}`}>
                    <h2 id={`dlx-${g().key}`}>{g().name}</h2>
                    <ul class="dlx-l">
                      <For each={g().items} keyed={(d) => d.key}>
                        {(d) => (
                          <li>
                            <button type="button" class="dlx-r" onClick={() => open(d())}>
                              <span class="dlx-i" aria-hidden="true">
                                <Ic i={iconFor(d().kind)} class="ic" />
                              </span>
                              <span class="dlx-t">
                                <span class="dlx-n">{d().name}</span>
                                <span class="dlx-s">
                                  <Show when={project ? undefined : projects().get(d().project ?? "")}>
                                    {(p) => (
                                      <span class="dlx-p">
                                        <ProjectIcon name={str(p().name)} icon={p().icon} class="dlx-pi" />
                                        {str(p().name)}
                                      </span>
                                    )}
                                  </Show>
                                  <Show when={from(d())}>{(t) => <span class="dlx-f">{t()}</span>}</Show>
                                </span>
                              </span>
                              <Show when={!phone()}>
                                <span class="dlx-v num">{d().revs > 1 ? `Rev ${d().revs}` : ""}</span>
                              </Show>
                              <time class="dlx-a num" title={fullTime(d().at)}>
                                {shortAgo(d().at, now())}
                              </time>
                            </button>
                          </li>
                        )}
                      </For>
                    </ul>
                  </section>
                )}
              </For>
            </Show>
          </Show>
        </Show>
      </Page>
    </div>
  );
}
