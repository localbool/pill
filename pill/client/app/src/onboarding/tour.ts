// The tour's moving parts: what its sample workspace holds (kept in the guide's progress), and what is only on screen
// for a moment (who has heard a fact yet, a Pill Pal's clip, a sample reply on its way). Nothing here reaches the hub.

import { createSignal } from "solid-js";
import { announce } from "../shell/Announcer";
import type { PalClip } from "../board/pillPal/Stage";
import { PLUGS, ROLES, RUNS_ON, factWords } from "./data";
import { pendingAsks } from "./state";
import type { Tour } from "./state";
import { progress, setProgress } from "./live";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/onboarding";

const tour = () => progress().tour;
const setTour = (change: (t: Tour) => Partial<Tour>) => setProgress((p) => ({ ...p, tour: { ...p.tour, ...change(p.tour) } }));

/** How many facts Workhorse and the assistant have heard: one memory, heard a beat after Hive. */
const [heard, setHeard] = createSignal({ w: progress().tour.facts.length, a: progress().tour.facts.length }, { ownedWrite: true });
export { heard };

/** A Pill Pal's clip on the desk, by its key: played, then back to idle. */
const [clips, setClips] = createSignal<Record<string, PalClip>>({}, { ownedWrite: true });
const clipTimers = new Map<string, ReturnType<typeof setTimeout>>();
export const clipOf = (key: string, rest: PalClip = "idle"): PalClip => clips()[key] ?? rest;
export function playClip(key: string, clip: PalClip, ms = 1400): void {
  clearTimeout(clipTimers.get(key));
  setClips((c) => ({ ...c, [key]: clip }));
  clipTimers.set(
    key,
    setTimeout(() => setClips((c) => {
      const next = { ...c };
      delete next[key];
      return next;
    }), ms),
  );
}

/** A sample request on its way to Hive (beat 5): the reply comes a moment later. */
const [sending, setSending] = createSignal(false, { ownedWrite: true });
export { sending };

const timers = new Set<ReturnType<typeof setTimeout>>();
function later(ms: number, fn: () => void) {
  const t = setTimeout(() => {
    timers.delete(t);
    fn();
  }, ms);
  timers.add(t);
}

export const act = {
  fact(i: number) {
    if (tour().facts.includes(i)) return;
    const n = tour().facts.length + 1;
    setTour((t) => ({ facts: [...t.facts, i] }));
    playClip("hive", "post");
    announce(t("onboarding.say.knows", { fact: factWords(i) }));
    later(350, () => {
      setHeard((h) => ({ ...h, w: n }));
      playClip("workhorse", "post");
    });
    later(700, () => setHeard((h) => ({ ...h, a: n })));
  },
  dial(id: string) {
    setTour(() => ({ dial: id }));
    const n = pendingAsks({ dial: id, asks: tour().asks }).length;
    announce(n === 1 ? t("onboarding.say.needsOne") : t("onboarding.say.needsMany", { n }));
  },
  b2(id: string) {
    setTour(() => ({ b2: id }));
  },
  ask(id: string, res: "approved" | "denied") {
    setTour((t) => ({ asks: { ...t.asks, [id]: res } }));
    playClip("hive", res === "approved" ? "merged" : "error");
    announce(res === "approved" ? t("onboarding.approved") : t("onboarding.denied"));
  },
  steer(id: string) {
    setTour((t) => ({ steered: { ...t.steered, [id]: true } }));
    // The reply lands in the thread, whose log says it: no second announcement.
    playClip("workhorse", "post");
  },
  place(id: "home" | "project") {
    setTour(() => ({ place: id, mention: "" }));
  },
  mention(who: string) {
    setTour(() => ({ mention: who }));
    announce(t("onboarding.say.answersNext", { who }));
  },
  runs(role: "hive" | "workhorse", harness: string) {
    setTour((t) => ({ runsOn: { ...t.runsOn, [role]: harness } }));
    announce(t("onboarding.say.runsOn", { role: role === "hive" ? "Hive" : "Workhorse", harness: RUNS_ON.find((r) => r[0] === harness)?.[1] ?? harness }));
  },
  role(id: string) {
    if (tour().roles.includes(id)) return;
    setTour((t) => ({ roles: [...t.roles, id] }));
    announce(t("onboarding.say.roleAdded", { role: ROLES.find((r) => r.id === id)?.name ?? id }));
  },
  plug(id: string) {
    if (sending() || tour().plugged.includes(id)) return;
    if (tour().plug === id) return void setTour(() => ({ plug: "", plugDraft: "" }));
    setTour(() => ({ plug: id, plugDraft: PLUGS[id]!.draft }));
    announce(t("onboarding.say.draftReady"));
  },
  draft(text: string) {
    setTour(() => ({ plugDraft: text }));
  },
  plugSend() {
    const text = tour().plugDraft.trim();
    const id = tour().plug;
    if (sending() || !text || !id) return;
    setTour((t) => ({ plugLog: [...t.plugLog, ["me", text]], plugDraft: "" }));
    setSending(true);
    // Send goes as the draft does: the keyboard moves on to the next thing to ask for, or once every one is asked for,
    // to the step's own Set up Pill.
    const left = Object.keys(PLUGS).filter((p) => p !== id && !tour().plugged.includes(p));
    requestAnimationFrame(() => {
      const chip = left.length ? document.querySelector<HTMLElement>(`.onb .onb-try .onb-chip[data-plug="${left[0]}"]`) : null;
      (chip ?? (document.querySelector(".onb .onb-acts .onb-btn.pri") as HTMLElement | null))?.focus();
    });
    playClip("hive", "thinking", 900);
    later(900, () => {
      const back = PLUGS[id]!.back;
      setTour((t) => ({ plugLog: [...t.plugLog, ["Hive", back]], plugged: [...t.plugged, id], plug: "" }));
      setSending(false);
      // Said by the thread's log as it lands: no second announcement.
      playClip("hive", "post");
    });
  },
};

/** The tour started over: what is on its way is dropped, and every fact forgotten. */
export function resetTour(): void {
  for (const t of timers) clearTimeout(t);
  timers.clear();
  for (const t of clipTimers.values()) clearTimeout(t);
  clipTimers.clear();
  setClips({});
  setSending(false);
  setHeard({ w: 0, a: 0 });
}
