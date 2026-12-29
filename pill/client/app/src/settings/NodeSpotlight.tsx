// A Mac's Spotlight, on its page (Settings, Places): one switch keeps the code and AI folders there out of it. On, a
// folded row says how many and opens the list in place, a checklist: checked is excluded, unchecked stays in Spotlight,
// and the folders added here are taken away again. The hub keeps what is set and sends it to the Mac as it connects, so
// it is set while the Mac is away too. Mounted by Places only for a Mac, where the hub offers it (the
// `spotlight_exclusions_ui` feature): nothing here is drawn, and none of its commands sent, elsewhere.

import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { status } from "../sync";
import { Ic, iso, str } from "../ui";
import { Btn, IconBtn } from "../kit/Button";
import { Field } from "../kit/Field";
import { Sheet } from "../kit/Sheet";
import { toast } from "../kit/Toast";
import { plainWords } from "../shell/refusals";
import { LActs, LRow, LRows, LSection } from "./DetailParts";
import { LSwitch, LWords, PressPill, Why, uid, useAct } from "./Form";
import type { Wrote } from "./Form";
import { Facts } from "./NodeStorage";
import { machineWords } from "./nodeStorageModel";
import { since, useSecond } from "./Overlay";
import { noLine, lineUp } from "./vaultParts";
import { GROUPS, KEPT, changed, foldOf, pending, reportOf, rowsOf, settingsOf, summed, typed } from "./nodeSpotlightModel";
import type { Change, FolderRow } from "./nodeSpotlightModel";
import "./node-storage.css";
import "./node-spotlight.css";
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";

/** The one thing a person cannot see of it. */
const HELP = () => t("settings.nodeSpotlight.finderSearchSkipsTheseFolders");
/** How long a change the hub took is shown as made while the row that says so is still on its way. */
const ECHO_MS = 3000;

/** A path in the code face, in its own order whichever way the page reads, never cut. */
const Path = (props: { of: string; id?: string }): JSX.Element => (
  <code class="nsp-p" dir="ltr" id={props.id}>
    {props.of}
  </code>
);

/** One folder. Its words' room is kept while it has none, so its path never wraps anew under the finger. */
function Folder(props: { row: FolderRow; onPress: (row: FolderRow) => void; onRemove: (row: FolderRow, from: HTMLElement) => void }): JSX.Element {
  const at = uid("nsp-f");
  const r = () => props.row;
  const line = () => (r().line ? <span class="nsp-line">{iso(r().line)}</span> : undefined);
  const said = () => (
    <span class={["us-row-v", { fault: r().fault, "nsp-room": !r().words }]} id={`${at}-w`} aria-hidden={r().words ? undefined : "true"}>
      {r().words || KEPT()}
    </span>
  );
  const mark = () => <Ic i="i-check" class="ic s" />;
  return (
    <li data-folder={r().path}>
      <Show
        when={r().press}
        fallback={
          <div class="us-row" data-mark={r().remove ? undefined : r().mark} data-quiet={r().quiet ? "" : undefined} data-dim={r().dim ? "" : undefined}>
            <LWords name={<Path of={r().path} />} line={line()} />
            <span class="us-row-e">
              <Show when={r().words}>{said()}</Show>
              <Show when={r().remove} fallback={mark()}>
                <IconBtn icon="i-x" class="nsp-x" label={t("settings.nodeSpotlight.remove", { path: r().path })} tip={t("settingsInline.settings.remove3")} onClick={(e) => props.onRemove(r(), e.currentTarget as HTMLElement)} />
              </Show>
            </span>
          </div>
        }
      >
        <button type="button" class="us-row" role="checkbox" aria-checked={r().mark} data-dim={r().dim ? "" : undefined} aria-labelledby={`${at}-n`} aria-describedby={[r().words ? `${at}-w` : "", r().line ? `${at}-s` : ""].filter(Boolean).join(" ") || undefined} onClick={() => props.onPress(r())}>
          <LWords name={<Path of={r().path} id={`${at}-n`} />} line={line()} lineId={`${at}-s`} />
          <span class="us-row-e">
            {said()}
            {mark()}
          </span>
        </button>
      </Show>
    </li>
  );
}

export function NodeSpotlight(props: { node: Row; online: boolean; hubUp: boolean }): JSX.Element {
  const now = useSecond();
  const id = () => str(props.node.id);
  const report = createMemo(() => reportOf(props.node.spotlight_status));

  // ---------------------------------------------------------- what is set, with each press still on its way
  // A press is laid over the row's settings until the row itself says it (`upTo`, the revision the hub took it at) or it
  // is refused: the row pressed never goes back and forth, and every count is of what is shown.
  type Out = { change: Change; upTo: number };
  const [out, setOut] = createSignal<readonly Out[]>([], { ownedWrite: true });
  const timers = new Set<ReturnType<typeof setTimeout>>();
  onCleanup(() => timers.forEach(clearTimeout));
  const own = useAct(() => t("settingsInline.form.notChanged"));
  const drop = (one: Out) => setOut((all) => all.filter((o) => o !== one));
  const set = createMemo(() => {
    const rev = Number(props.node.rev ?? 0);
    return out().filter((o) => o.upTo > rev).reduce((s, o) => changed(s, o.change), settingsOf(props.node.spotlight));
  });
  const configure = async (change: Change): Promise<Wrote> => {
    const one: Out = { change, upTo: Number.POSITIVE_INFINITY };
    setOut((all) => [...all, one]);
    // What came of this press alone: another may be out beside it. One the hub had already made so has no revision of
    // its own to wait for: it is let go of by time.
    const done = await own.run("node.spotlight_configure", { node: id(), ...change });
    if (!done.ok) {
      drop(one);
      return done.why || false;
    }
    const taken: Out = { change, upTo: done.rev || Number.POSITIVE_INFINITY };
    setOut((all) => all.map((o) => (o === one ? taken : o)));
    const timer = setTimeout(() => (timers.delete(timer), drop(taken)), ECHO_MS);
    timers.add(timer);
    return true;
  };
  const refusal = (wrote: Wrote) => void (wrote !== true && toast({ text: wrote || t("settingsInline.form.notChanged"), tone: "fault" }));

  /** Folders macOS would not give back, checked again here since the Mac last looked. */
  const [again, setAgain] = createSignal<ReadonlySet<string>>(new Set<string>(), { ownedWrite: true });
  const rows = createMemo(() => rowsOf(set(), report(), again()));
  const sums = createMemo(() => summed(rows()));
  const fold = createMemo(() => foldOf(set(), report(), rows(), props.online));
  const waiting = () => pending(set(), report());
  const [open, setOpen] = createSignal(false);
  const list = uid("nsp-l");
  let add: HTMLButtonElement | undefined;
  let groups: HTMLDivElement | undefined;

  // ---------------------------------------------------------- the row pressed stays under the finger
  // Unchecked, a folder brings in those inside it with the Mac's next report, and checked again takes them away: rows
  // over the one pressed. Until that report has landed, the page is scrolled by whatever they added or took. The
  // browser's own anchoring is off till then, or the two would both move it.
  let held: { path: string; scrollers: ReadonlyArray<{ el: HTMLElement; anchoring: string }> } | undefined;
  const topOf = (path: string) => [...(groups?.querySelectorAll<HTMLElement>("li[data-folder]") ?? [])].find((li) => li.dataset.folder === path)?.getBoundingClientRect().top;
  const letGo = () => {
    for (const s of held?.scrollers ?? []) s.el.style.overflowAnchor = s.anchoring;
    held = undefined;
  };
  const hold = (path: string) => {
    letGo();
    // Every one around it that may scroll: the nearest (the page's body) has no room to, the one around that has.
    const scrollers: { el: HTMLElement; anchoring: string }[] = [];
    for (let el = groups?.parentElement; el; el = el.parentElement) if (/auto|scroll/.test(getComputedStyle(el).overflowY)) scrollers.push({ el, anchoring: el.style.overflowAnchor });
    for (const s of scrollers) s.el.style.overflowAnchor = "none";
    held = { path, scrollers };
  };
  createEffect(
    // Where it is on screen, read before the page changes and put right after it has, in one turn: never a frame painted
    // between the two. Of the screen and not of what scrolls, which a page grown shorter has already moved by itself.
    () => ({ rows: rows(), waits: waiting(), top: held && topOf(held.path) }),
    ({ waits, top }) => {
      const now = held && topOf(held.path);
      if (held && top !== undefined && now !== undefined) {
        let by = now - top;
        for (const { el } of held.scrollers) {
          if (!by) break;
          const was = el.scrollTop;
          el.scrollTop = was + by;
          by -= el.scrollTop - was;
        }
      }
      if (waits) return;
      letGo();
      setAgain((had) => (had.size ? new Set<string>() : had));
    },
  );
  onCleanup(letGo);

  const press = (row: FolderRow) => {
    hold(row.path);
    const stuck = "remove_keep_indexed" in row.press! && row.mark === "mixed";
    if (stuck) setAgain((had) => new Set([...had, row.path]));
    void configure(row.press!).then((wrote) => {
      if (wrote !== true && stuck) setAgain((had) => new Set([...had].filter((path) => path !== row.path)));
      refusal(wrote);
    });
  };
  /** Gone at once, with a way back. The keyboard's place goes to the next Remove, else to Add folder. */
  const remove = (row: FolderRow, from: HTMLElement) => {
    const all = [...(groups?.querySelectorAll<HTMLElement>(".nsp-x") ?? [])];
    const next = all[all.indexOf(from) + 1] ?? all[all.indexOf(from) - 1];
    void configure(row.remove!).then((wrote) => {
      if (wrote !== true) return refusal(wrote);
      toast({ text: t("settings.nodeSpotlight.removed", { path: row.path }), actions: [{ label: t("settingsInline.desktopIntegrationSection.undo"), undo: true, run: () => void configure({ add_extra_paths: [row.path] }).then(refusal) }] });
    });
    requestAnimationFrame(() => (next?.isConnected ? next : add)?.focus({ preventScroll: true }));
  };

  // ---------------------------------------------------------- a fresh look
  // Done once the Mac's own report is a later one, or it is refused; PressPill lets go by itself after 15 seconds.
  const live = useAct(() => t("settings.nodeSpotlight.notChecked"));
  let look: { from: number; done: () => void } | undefined;
  const settle = () => {
    const was = look;
    look = undefined;
    was?.done();
  };
  /** Sent only on an open line: with it down the app would hold the order and send it later, with nobody watching. */
  const check = (): Promise<void> | void => {
    if (!lineUp()) return void live.setWhy(noLine());
    return new Promise<void>((done) => {
      settle();
      const mine = { from: report()?.checkedAt ?? 0, done };
      look = mine;
      void live.act("node.spotlight_refresh", { node: id() }).then((ok) => void (!ok && look === mine && settle()));
    });
  };
  createEffect(() => status()?.line === "open", (up) => void (up && live.why() === noLine() && live.setWhy("")));
  createEffect(
    () => report()?.checkedAt ?? 0,
    (at) => {
      if (look && at <= look.from) return;
      live.setWhy("");
      settle();
    },
  );
  onCleanup(settle);
  const away = () => !props.online || !props.hubUp;

  // ---------------------------------------------------------- a folder added
  const [adding, setAdding] = createSignal(false);
  const [text, setText] = createSignal("");
  const [fault, setFault] = createSignal("");
  const [sending, setSending] = createSignal(false);
  const start = () => (setText(""), setFault(""), setAdding(true));
  const submit = async () => {
    if (sending()) return;
    const { path, fault: wrong } = typed(text(), set(), rows(), report()?.home ?? "");
    if (wrong) return void setFault(wrong);
    setSending(true);
    const wrote = await configure({ add_extra_paths: [path] });
    setSending(false);
    if (wrote !== true) return void setFault(wrote || t("settingsInline.desktopIntegrationSection.notAdded"));
    // The list opens with it, so one that is not there is seen to be.
    setOpen(true);
    setAdding(false);
  };

  // ---------------------------------------------------------- what stands over the buttons
  const unavailable = () => report()?.unavailable ?? "";
  const whole = createMemo(() => (report()?.error ? machineWords(plainWords(report()!.error, t("settings.nodeSpotlight.lastCheckDidntFinish"))) : ""));
  /** Off, and folders of Pill's still out of Spotlight: it could not give them back. */
  const left = () => (!set().enabled && !waiting() ? (report()?.managed ?? 0) : 0);

  return (
    <LSection
      find="Spotlight" name={t("settings.nodeSpotlight.spotlight")}
      class="nsto nsp"
      data={{ "data-spotlight": id() }}
      note={
        <Show when={!unavailable()}>
          <span class="nsto-note">
            <Show when={props.online} fallback={<span>{t("settings.nodeStorage.appliesWhenOnline")}</span>}>
              <Show
                when={waiting()}
                fallback={<Show when={set().enabled || left() || whole() ? report()?.checkedAt : 0}>{(at) => <span class="num">{iso(t("settings.nodeSpotlight.checked", { since: since(at(), now()) }))}</span>}</Show>}
              >
                <span class="u-chip">{t("settings.addModelsModal.applying")}</span>
              </Show>
            </Show>
          </span>
        </Show>
      }
    >
      <LRows>
        {/* One left on can always be turned off, whatever its Mac runs. */}
        <LSwitch find="Exclude code and AI folders" name={t("settings.nodeSpotlight.excludeCodeAiFolders")} help={HELP()} line={unavailable() || undefined} disabled={!!unavailable() && !set().enabled} checked={set().enabled} onChange={(enabled) => configure({ enabled })} />
        <Show when={set().enabled && !unavailable()}>
          <Show when={fold().opens} fallback={<LRow class="nsp-fold" find="Folders" name={t("settings.nodeSpotlight.folders")} value={fold().value} />}>
            <li class="nsp-fold">
              <button type="button" class="us-row nsto-fold" aria-expanded={open() ? "true" : "false"} aria-controls={list} onClick={() => setOpen(!open())}>
                <LWords name={t("settings.nodeSpotlight.folders")} line={sums().facts.length ? <Facts of={sums().facts} /> : undefined} />
                <span class="us-row-e">
                  <Show when={sums().failed}>
                    <span class="us-row-v num fault nsp-bad">{iso(t("settings.nodeSpotlight.failed", { failed: String(sums().failed) }))}</span>
                  </Show>
                  <span class="us-row-v num">{iso(fold().value)}</span>
                  <Ic i="i-down" class="ic s" />
                </span>
              </button>
            </li>
          </Show>
        </Show>
      </LRows>
      <Show when={set().enabled && !unavailable()}>
        <div id={list} class="nsto-rules nsp-list" hidden={!open() || !rows().length} ref={(el) => (groups = el)}>
          <Show when={open()}>
            <For each={GROUPS.filter((g) => rows().some((r) => r.group === g.id))} keyed={(g) => g.id}>
              {(g) => (
                <div role="group" class="nsp-gr" aria-labelledby={`${list}-${g().id}`} data-group={g().id}>
                  <h3 class="nsp-g" id={`${list}-${g().id}`}>
                    {g().name}
                  </h3>
                  <LRows class="us-checks">
                    <For each={rows().filter((r) => r.group === g().id)} keyed={(r) => r.path}>
                      {(r) => <Folder row={r()} onPress={press} onRemove={remove} />}
                    </For>
                  </LRows>
                </div>
              )}
            </For>
            <Show when={report()?.more}>{(more) => <p class="us-none nsp-more num">{iso(t("settings.nodeSpotlight.more", { more: more() }))}</p>}</Show>
          </Show>
        </div>
      </Show>
      <Show when={!unavailable() && whole()}>
        <p class="us-none fault" role="alert">
          {iso(whole())}
        </p>
      </Show>
      <Show when={left()}>
        {(n) => (
          <p class="us-none fault" role="alert">
            {iso(t(n() === 1 ? "settings.nodeSpotlight.foldersStillExcluded.one" : "settings.nodeSpotlight.foldersStillExcluded.many", { n: n() }))}
          </p>
        )}
      </Show>
      <Show when={!unavailable() && (set().enabled || left() || whole())}>
        <LActs>
          <Show when={set().enabled} fallback={<PressPill label={t("settingsInline.settings.tryAgain")} busy={t("settingsInline.nodeSpotlight.checking")} disabled={away()} onPress={check} />}>
            <Btn ref={(b) => (add = b)} aria-haspopup="dialog" onClick={start}>
              {t("settings.nodeSpotlight.addFolder")}
            </Btn>
            <PressPill label={t("settings.mobileOtaSection.checkNow")} busy={t("settingsInline.nodeSpotlight.checking")} disabled={away()} onPress={check} />
          </Show>
          <Why why={live.why()} />
        </LActs>
      </Show>
      <Sheet
        open={adding()}
        title={t("settings.nodeSpotlight.addFolder")}
        initialFocus=".u-input"
        class="nsp-sh"
        onClose={() => setAdding(false)}
        foot={
          <>
            <Btn onClick={() => setAdding(false)}>{t("settingsInline.form.cancel")}</Btn>
            <Btn kind="pri" disabled={sending()} onClick={() => void submit()}>
              {t("settingsInline.form.add")}
            </Btn>
          </>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Field label={t("settings.attachPlugin.folder")} mono value={text()} placeholder="~/work/exports" error={fault()} onInput={(v) => (setText(v), setFault(""))} />
        </form>
      </Sheet>
    </LSection>
  );
}
