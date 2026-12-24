// Where a project's capsule goes: its icon on the rail, which keeps its place empty until it lands.

import { createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Leg } from "./flight";
import { phone } from "../route";

/** How long an icon's capsule is drawn, as a share of its picture (art/). */
const LONG = 0.96;
const [away, setAway] = createSignal<string | null>(null, { ownedWrite: true });
/** A project's capsule is on its way: its icon is kept back until it lands (null). */
export const leaving = (project: string | null): void => void setAway(project);
export const onItsWay = (project: string): boolean => away() === project;

/** A project's icon on the rail: it comes up as its capsule lands. */
export function RailPlace(props: { project: string; children: JSX.Element }): JSX.Element {
  return (
    <span class="cft-rc" data-away={onItsWay(props.project) ? "" : undefined}>
      {props.children}
    </span>
  );
}
/** Its button on the rail, once it is there and seen. */
export function railPlace(project: string): Leg | null {
  const r = document.querySelector<HTMLElement>(`.rail button[data-project="${CSS.escape(project)}"]`)?.getBoundingClientRect();
  return r && r.width > 0 && r.right > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2, len: 30 * LONG } : null;
}
/**
 * The rail's button; on a phone, where the rail is put away, the dock's Home, or below the page where that would be, on a
 * screen that has no dock. None while a rail that is there has not brought the project in yet.
 */
export function homePlace(project: string): Leg | null {
  const r = railPlace(project);
  if (r || !phone()) return r;
  const d = document.querySelector<HTMLElement>('.u-dock-b[data-tab="home"]')?.getBoundingClientRect();
  return d && d.width ? { x: d.left + d.width / 2, y: d.top + d.height * 0.36, len: 22 } : { x: innerWidth * 0.14, y: innerHeight + 40, len: 34 };
}
/** What it went into takes it. */
export function nod(project: string): void {
  const el = document.querySelector<HTMLElement>(`.rail button[data-project="${CSS.escape(project)}"]`) ?? document.querySelector<HTMLElement>('.u-dock-b[data-tab="home"]');
  el?.animate([{ scale: 1 }, { scale: 1.16, offset: 0.3 }, { scale: 1 }], { duration: 420, easing: "cubic-bezier(0.22,1,0.36,1)" });
}
