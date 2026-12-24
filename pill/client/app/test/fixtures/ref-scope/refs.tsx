// What test/ref-scope.test.mjs reads: refs that break Solid's dev-build ref rules (each `bad:` line), refs that
// keep them (`good:`), and ones with a function or a call in it that cannot be read (`unresolved:`). Never built: outside `src`, so neither
// the app nor `tsc -p .` reads it. Lines are asserted by number: add new cases at the end.
import { Show, createEffect, createMemo, createSignal, onCleanup, onCleanup as later, untrack } from "solid-js";
import type { JSX } from "solid-js";

function listen(el: HTMLElement) {
  const on = () => {};
  el.addEventListener("click", on);
  onCleanup(() => el.removeEventListener("click", on));
}
const watch = (el: HTMLElement) => listen(el);
// A factory handing back the ref (`const r = useThing()`), as keepScroll does.
function useWatched(): (el: HTMLElement) => void {
  return (el) => listen(el);
}
// A pair whose second is the ref (`const [, r] = useThing()`), as useWidth does.
function useMeasured(): [() => number, (el: HTMLElement) => void] {
  return [() => 0, (el) => void createEffect(() => el.offsetTop, () => {})];
}
// An object holding the ref as a property (`live.ref`), and one holding it by shorthand (`{ ref }`).
const live = { ref: (el: HTMLElement) => onCleanup(() => el.remove()) };
function useCard() {
  const ref = (el: HTMLElement) => later(() => el.remove());
  return { ref };
}
// A type's members (as `CommentFold`'s): what the app's object written to that type puts there.
type Keeper = { keep: (el: HTMLElement) => void; hold: (el: HTMLElement) => void };
function useKeeper(): Keeper {
  let held: HTMLElement | undefined;
  return { keep: (el) => (held = el), hold: (el) => onCleanup(() => (held = el)) };
}
// A helper that runs what it is handed.
function via(el: HTMLElement, f: (el: HTMLElement) => void) {
  f(el);
}
// A generic passthrough: its call is what it is handed.
function once<T>(f: T): T {
  return f;
}
const drop = (el: HTMLElement) => onCleanup(() => el.remove());
// A member written by a getter, and one written later by assignment.
type Grab = { name: string; grab: (el: HTMLElement) => void };
const grabber: Grab = {
  name: "g",
  get grab() {
    return (el: HTMLElement) => onCleanup(() => el.remove());
  },
};
type Box = { name: string; put: (el: HTMLElement) => void };
const box: Box = { name: "b", put: () => {} };
box.put = (el) => onCleanup(() => el.remove());
// A `let` given its function by `??=`.
let late: ((el: HTMLElement) => void) | undefined = undefined;
late ??= (el) => onCleanup(() => el.remove());
// Two members each filled from the other, one of them with a cleanup too.
type RunA = { id: 1; run: (el: HTMLElement) => void };
type RunB = { id: 2; run: (el: HTMLElement) => void };
const ra: RunA = { id: 1, run: (el) => void el };
const rb: RunB = { id: 2, run: ra.run };
const ra2: RunA = { id: 1, run: rb.run };
const rb2: RunB = { id: 2, run: (el) => onCleanup(() => el.remove()) };
// An overloaded function of the app's: its implementation is read.
function over(n: number): number;
function over(s: string): string;
function over(v: unknown) {
  return v;
}
// A component handing its ref on, drawn but never given one.
function Forward(props: { label: string; ref?: (el: HTMLElement) => void }): JSX.Element {
  // good: a prop the app never gives is never set
  return <b title={props.label} ref={(el) => props.ref?.(el)} />;
}
function Inner(): JSX.Element {
  return <span />;
}

export function Refs(props: { take: (el: HTMLElement) => void }): JSX.Element {
  const [n] = createSignal(0);
  const [, setEl] = createSignal<HTMLElement>();
  let kept: HTMLElement | undefined;
  onCleanup(() => kept?.remove());
  const setKept = (el: HTMLElement) => (kept = el);
  const watched = useWatched();
  const [, measure] = useMeasured();
  const card = useCard();
  const keeper = useKeeper();
  return (
    <div>
      <i ref={(el) => onCleanup(() => el.remove())} /> {/* bad: a cleanup in the ref itself */}
      <b ref={(el) => createEffect(n, () => void el.offsetTop)} /> {/* bad: an effect in the ref */}
      <u ref={() => void createMemo(n)} /> {/* bad: a memo in the ref */}
      <s ref={() => void createSignal(() => n() + 1)} /> {/* bad: a derived signal in the ref */}
      <em ref={(el) => watch(el)} /> {/* bad: a cleanup two helpers away */}
      <strong ref={listen} /> {/* bad: the helper as the ref itself */}
      <p ref={() => void (<Show when={n()}>{"x"}</Show>)} /> {/* bad: a component (a root in dev) drawn in the ref */}
      <q ref={() => void (<Inner />)} /> {/* bad: the app's own component, a root in dev too */}
      <dd ref={watched} /> {/* bad: a factory's ref */}
      <dt ref={measure} /> {/* bad: a pair's ref, its second */}
      <ol ref={live.ref} /> {/* bad: an object's ref property */}
      <ul ref={card.ref} /> {/* bad: a ref by shorthand, its cleanup imported under another name */}
      <li ref={(el) => untrack(() => onCleanup(() => el.remove()))} /> {/* bad: a cleanup in what untrack runs at once */}
      <a ref={(el) => (setKept(el), el.addEventListener("focus", () => {}), void createSignal(0))} /> {/* good: DOM work, state, a cleanup the component owns */}
      <code ref={(el) => el.addEventListener("click", () => onCleanup(() => {}))} /> {/* good: a cleanup in a function only handed on */}
      <kbd ref={kept} /> {/* good: a variable the element is written into */}
      <samp ref={setEl} /> {/* good: a signal's setter */}
      <var ref={props.take} /> {/* unresolved: a function from props, not read here */}
      <Show when={n() > 0}>
        {(_on) => {
          // good: an effect in the branch that draws the field, the ref only keeping it
          let field: HTMLElement | undefined;
          createEffect(n, () => void field?.offsetTop);
          return <mark ref={(el) => (field = el)} />;
        }}
      </Show>
      <abbr ref={keeper.keep} /> {/* good: a type's member, read as the object the app fills it with */}
      <cite ref={(el) => keeper.keep(el)} /> {/* good: the same, called in the ref */}
      <sub ref={(el) => void (n() && el.focus())} /> {/* good: a signal's getter, the DOM's own call */}
      <sup ref={(el) => keeper.hold(el)} /> {/* bad: a type's member its object fills with a cleanup */}
      <del ref={(el) => props.take(el)} /> {/* unresolved: a function from props, called in the ref */}
      <ins ref={(el) => via(el, props.take)} /> {/* unresolved: a parameter a helper runs */}
      <Forward label="x" />
      <h1 ref={(el) => once(drop)(el)} /> {/* bad: a cleanup through a generic passthrough's call */}
      <h2 ref={(el) => grabber.grab(el)} /> {/* bad: a member a getter writes with a cleanup */}
      <h3 ref={(el) => box.put(el)} /> {/* bad: a member assigned a cleanup later */}
      <h4 ref={(el) => late?.(el)} /> {/* bad: a let given a cleanup by ??= */}
      <h5 ref={(el) => rb.run(el)} /> {/* bad: a member filled with a cleanup, read first */}
      <h6 ref={(el) => ra.run(el)} /> {/* bad: a member filled from it, read after */}
      <small ref={(el) => void over(el.id)} /> {/* good: an overloaded function, its implementation read */}
    </div>
  );
}
