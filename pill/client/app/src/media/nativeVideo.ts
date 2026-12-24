// A `<video>` built in the live `document` itself (`document.createElement`), never cloned from a template.
//
// Solid compiles a JSX `<video>` into `template("<video …>")`, and each one shown is the template content's first child
// cloned (`cloneNode`). WebKit on iOS 27 / Safari 27 (`311380@main`, WebKit bugs 323213 and 320979, Solid #2969) gives a
// video made that way the inert template document's lazy-load observer at construction and never moves it once the
// video is put in the page: the video believes it is never on screen, so its sound plays, its size is known and the
// player's controls work, while its picture stays black. One made here, in the page's own document, has the page's.
//
// Every `<video>` the app shows is made here (`test/native-video.test.mjs` holds that no `.tsx` writes one in JSX). What
// a JSX `<video>` was given is given here the same way: attributes and properties set once, the reactive ones (`src`,
// `class`, `controls`, `hidden`, `aria-label`) followed by an effect, every `on…` handler added as the element's own
// listener (so `e.currentTarget` is the video, and `e.stopImmediatePropagation()` keeps it from listeners added after,
// as Video.js's are), and `ref` given the element. The listeners go when the scope that made it does.

import { createEffect, onCleanup, untrack } from "solid-js";

/** A value as given: fixed, or an accessor followed while the video shows. */
export type Reactive<T> = T | (() => T);

/** An event the video raised, its `currentTarget` the video. */
export type VideoEvent = Event & { currentTarget: HTMLVideoElement };
export type VideoHandler = (e: VideoEvent) => void;

export interface NativeVideoProps {
  src?: Reactive<string | null | undefined>;
  class?: Reactive<string | null | undefined>;
  "aria-label"?: Reactive<string | null | undefined>;
  /** The browser's own controls. */
  controls?: Reactive<boolean | undefined>;
  hidden?: Reactive<boolean | undefined>;
  /** Starts muted (`muted`, and the property: a phone plays a muted video inline unasked). */
  muted?: boolean;
  preload?: "none" | "metadata" | "auto";
  /** Plays in place on a phone, never taken full screen: `playsinline`, `webkit-playsinline` and the property. */
  playsInline?: boolean;
  /** Never played elsewhere: `disableremoteplayback`, and AirPlay denied (`x-webkit-airplay="deny"`). */
  disableRemotePlayback?: boolean;
  ref?: (el: HTMLVideoElement) => void;
  /** `onTimeUpdate`, `onError`, …: each the listener for its event (`timeupdate`, `error`, …). */
  [handler: `on${string}`]: VideoHandler | undefined;
}

/** A handler's event: `onLoadedMetadata` is `loadedmetadata`, as Solid names them. */
export function eventOf(prop: string): string | null {
  return /^on[A-Z]/.test(prop) ? prop.slice(2).toLowerCase() : null;
}

/** Whether a value is an accessor to follow. */
const isAccessor = <T>(v: Reactive<T>): v is () => T => typeof v === "function";

/**
 * Sets a value now and, when it is an accessor, again each time it changes. `apply` must leave the element as it is when
 * given what it already holds: the effect's first run may give the value just set.
 */
function bind<T>(value: Reactive<T> | undefined, apply: (v: T) => void): void {
  if (value === undefined) return;
  if (!isAccessor(value)) return apply(value);
  apply(untrack(value));
  createEffect(value, (v) => apply(v));
}

/** Sets an attribute, or takes it off when there is none to say. */
function attr(el: HTMLElement, name: string, v: string | null | undefined): void {
  if (v === null || v === undefined) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== v) el.setAttribute(name, v);
}

/**
 * A `<video>` made in the live `document`, wired as a JSX `<video>` with these props would be. Called within a reactive
 * scope (a component, or a part of one), whose end takes its listeners off.
 */
export function createNativeVideo(props: NativeVideoProps): HTMLVideoElement {
  const el = document.createElement("video");
  if (props.playsInline) {
    el.setAttribute("playsinline", "");
    el.setAttribute("webkit-playsinline", "");
    el.playsInline = true;
  }
  if (props.disableRemotePlayback) {
    el.setAttribute("disableremoteplayback", "");
    el.setAttribute("x-webkit-airplay", "deny");
    (el as HTMLVideoElement & { disableRemotePlayback?: boolean }).disableRemotePlayback = true;
  }
  if (props.muted) {
    el.setAttribute("muted", "");
    el.muted = true;
  }
  if (props.preload) el.setAttribute("preload", props.preload);
  bind(props.class, (v) => attr(el, "class", v || null));
  bind(props["aria-label"], (v) => attr(el, "aria-label", v ?? null));
  bind(props.controls, (v) => {
    if (el.controls !== !!v) el.controls = !!v;
  });
  bind(props.hidden, (v) => {
    if (el.hidden !== !!v) el.hidden = !!v;
  });

  // The listeners before the address, so nothing it raises goes unheard.
  const listeners: Array<[string, EventListener]> = [];
  for (const [prop, fn] of Object.entries(props)) {
    const type = eventOf(prop);
    if (!type || typeof fn !== "function") continue;
    const listener = fn as EventListener;
    el.addEventListener(type, listener);
    listeners.push([type, listener]);
  }
  onCleanup(() => {
    for (const [type, listener] of listeners) el.removeEventListener(type, listener);
  });

  bind(props.src, (v) => attr(el, "src", v || null));
  props.ref?.(el);
  return el;
}
