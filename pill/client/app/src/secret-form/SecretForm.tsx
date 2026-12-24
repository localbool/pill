// The `pill.link/secret` form (wiki `security/native-vault-cards-and-secret-forms` 1.2 and 3.3, VC-3): opened from a
// secret intake link an agent sent on a channel or in a thread. The page needs no hub of its own and no sign-in: the
// link names the hub (`?relay=&hub=` after the relay's redirect) and carries its key and a one-time token in the
// fragment (`#k=&t=`), which `main.tsx` takes out of the address before this is drawn. A relay other than pill.link is
// shown and confirmed before anything is dialled. The hub says what it asks for (`get_spec`); the member fills the
// typed fields and sends them once (`submit`), end to end; the fields are emptied as the press is taken, and the page
// says where it was kept, with the card's brand and last four alone.
//
// Nothing is kept on the device: no storage, no outbox, no log. A reload finds no link (it left the address), and says
// so; the token is good once.

import { For, Show, createSignal, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { KIND_NAMES, buildPayload, cardLabel, cardMetaOf, expiryText, fieldSpecsOf, kindOf } from "@pill/sync/vault";
import type { SecretKind, SecretPayload } from "@pill/sync/vault";
import { SecretIntakeError, SecretLinkError, getSecretSpec, secretRelayToConfirm, submitSecret, verifiedSecretLink } from "@pill/sync/secretIntake";
import type { SecretLink } from "@pill/sync/secretIntake";
import type { SecretIntakeKept, SecretIntakeSpec } from "@pill/sync/frames";
import { Ic, LOCKUP } from "./bits";
import { shortHub } from "../home/relayLink";
import type { SecretLinkParts } from "../home/relayLink";
import { TypedSecretFields } from "./TypedSecretFields";
import type { TypedSecretHandle } from "./TypedSecretFields";
import { expiresWords, saveWord } from "./words";

/** How the form reaches the hub: the real line, or a stand-in (the lab). */
export interface Intake {
  spec(link: SecretLink): Promise<SecretIntakeSpec>;
  submit(link: SecretLink, body: { label?: string; payload: SecretPayload }): Promise<SecretIntakeKept>;
}
const LIVE: Intake = { spec: (l) => getSecretSpec(l), submit: (l, b) => submitSecret(l, b) };

type State =
  | { at: "confirm"; relay: string; hub: string }
  | { at: "loading" }
  | { at: "form"; spec: SecretIntakeSpec }
  | { at: "done"; kept: SecretIntakeKept }
  | { at: "fault"; word: string; retry: boolean };

/** The words a fault is said in: short, a title's. */
function faultWord(e: unknown): { word: string; retry: boolean } {
  if (e instanceof SecretLinkError) return { word: e.message, retry: false };
  if (e instanceof SecretIntakeError) {
    if (!e.refused) return { word: "Hub unreachable", retry: true };
    const m = e.message.toLowerCase();
    if (m.includes("expired")) return { word: "Link expired", retry: false };
    if (m.includes("used") || m.includes("burn")) return { word: "Link already used", retry: false };
    if (m.includes("another hub") || m.includes("key")) return { word: "Link not for this hub", retry: false };
    // The hub's own words are never a title: a refusal is said in the form's.
    return { word: "Link refused", retry: false };
  }
  return { word: "Hub unreachable", retry: true };
}

export interface SecretFormProps {
  /** The link's parts, taken out of the address already; null when the page was opened with none (a reload). */
  parts: SecretLinkParts | null;
  mode: "ink" | "paper";
  phone: boolean;
  intake?: Intake;
  /** Where the form starts (the lab): left out, it dials as the link says. */
  start?: State;
}

export function SecretForm(props: SecretFormProps): JSX.Element {
  const intake = props.intake ?? LIVE;
  let link: SecretLink | null = null;
  const [state, setState] = createSignal<State>({ at: "loading" });
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal("");
  const [filled, setFilled] = createSignal(false);
  const [label, setLabel] = createSignal("");
  // The hub the secret is sealed to, as the link names it (checked against its key first): always on the page.
  const [hub, setHub] = createSignal(props.start ? "abcdefgh" : "");
  // The time, so "14 min left" moves on and turns to Expired; a minute is enough, every 30 s.
  const [now, setNow] = createSignal(Date.now());
  const tick = setInterval(() => setNow(Date.now()), 30_000);
  let fields: TypedSecretHandle | undefined;
  let gone = false;
  onCleanup(() => {
    gone = true;
    clearInterval(tick);
    fields?.wipe();
    link = null;
  });

  const load = async () => {
    if (!link) return;
    setState({ at: "loading" });
    try {
      const spec = await intake.spec(link);
      if (gone) return;
      setLabel(spec.label ?? "");
      setState({ at: "form", spec });
    } catch (e) {
      if (!gone) setState({ at: "fault", ...faultWord(e) });
    }
  };

  onSettled(() => {
    if (props.start) {
      const s = props.start;
      if (s.at === "form") setLabel(s.spec.label ?? "");
      setState(s);
      return;
    }
    if (!props.parts) {
      setState({ at: "fault", word: "No link", retry: false });
      return;
    }
    const parts = props.parts;
    void (async () => {
      try {
        // Read, then the hub the address names bound to the key the fragment holds: never shown or dialled before.
        link = await verifiedSecretLink(parts);
      } catch (e) {
        if (!gone) setState({ at: "fault", ...faultWord(e) });
        return;
      }
      if (gone) return;
      if (link.mode === "relay") setHub(shortHub(link.hubId));
      const ask = secretRelayToConfirm(link);
      if (ask) {
        setState({ at: "confirm", ...ask });
        return;
      }
      void load();
    })();
  });

  const kindNow = (): SecretKind => {
    const s = state();
    return s.at === "form" ? kindOf(s.spec.secret_kind) : "generic";
  };
  const customFields = () => {
    const s = state();
    return s.at === "form" ? fieldSpecsOf(s.spec.fields) : [];
  };

  const send = async () => {
    const s = state();
    if (s.at !== "form" || busy()) return;
    setErr("");
    const built = buildPayload(kindNow(), fields?.read() ?? {}, customFields());
    if (!built.ok) {
      fields?.show(built.problems);
      return;
    }
    // The values leave the fields as the press is taken: a failure asks for them again, never keeps them.
    fields?.wipe();
    setBusy(true);
    try {
      // The lab's stand-in form has no link: its stand-in intake takes none.
      const kept = await intake.submit(link as SecretLink, { label: label().trim() || undefined, payload: built.payload });
      if (gone) return;
      link = null;
      setState({ at: "done", kept });
    } catch (e) {
      if (gone) return;
      const f = faultWord(e);
      if (f.retry) setErr("Not sent. Enter it again");
      else setState({ at: "fault", ...f });
    } finally {
      if (!gone) setBusy(false);
    }
  };

  const Row = (p: { k: string; children: JSX.Element }) => (
    <div class="vf-r">
      <dt>{p.k}</dt>
      <dd>{p.children}</dd>
    </div>
  );

  const Head = (p: { title: string }) => <h1 class="vf-t">{p.title}</h1>;

  const body = (): JSX.Element => {
    const s = state();
    switch (s.at) {
      case "confirm":
        return (
          <section class="vf-card u-on-panel" aria-labelledby="vf-h" data-state="confirm">
            <h1 class="vf-t" id="vf-h">
              Confirm relay
            </h1>
            <dl class="vf-kv">
              <Row k="Relay">
                <code class="vf-code">{s.relay}</code>
              </Row>
              <Row k="Hub">
                <code class="vf-code" title={s.hub}>
                  {shortHub(s.hub)}
                </code>
              </Row>
            </dl>
            <div class="vf-acts">
              <button type="button" class="u-btn pri" onClick={() => void load()}>
                <span>Connect via this relay</span>
              </button>
              <button type="button" class="u-btn" onClick={() => ((link = null), setState({ at: "fault", word: "Cancelled", retry: false }))}>
                <span>Cancel</span>
              </button>
            </div>
          </section>
        );
      case "loading":
        return (
          <section class="vf-card u-on-panel" aria-busy="true" data-state="loading">
            <h1 class="vf-t">Connecting</h1>
            <div class="vf-skel" aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
          </section>
        );
      case "fault":
        return (
          <section class="vf-card u-on-panel" data-state="fault" aria-labelledby="vf-h">
            <h1 class="vf-t vf-fault" id="vf-h">
              <Ic i="i-fault" class="u-ic" />
              {s.word}
            </h1>
            <Show when={s.retry}>
              <div class="vf-acts">
                <button type="button" class="u-btn pri" onClick={() => void load()}>
                  <span>Retry</span>
                </button>
              </div>
            </Show>
          </section>
        );
      case "done": {
        const card = s.kept.kind === "card" ? cardMetaOf(s.kept.meta) : null;
        return (
          <section class="vf-card u-on-panel" data-state="done" aria-labelledby="vf-h" tabindex="-1" ref={(el) => requestAnimationFrame(() => el.isConnected && el.focus({ preventScroll: true }))}>
            <div class="vf-done-mk" aria-hidden="true">
              <Ic i="i-check" class="u-ic" />
            </div>
            <h1 class="vf-t" id="vf-h">
              Saved to vault
            </h1>
            <dl class="vf-kv">
              <Row k="Name">
                <code class="vf-code">{s.kept.name}</code>
              </Row>
              <Row k="Kind">
                <span class="u-chip">{KIND_NAMES[kindOf(s.kept.kind)]}</span>
              </Row>
              <Show when={card}>
                {(c) => (
                  <>
                    <Row k="Card">
                      <span class="vf-num">{cardLabel(c())}</span>
                    </Row>
                    <Show when={expiryText(c())}>
                      <Row k="Expires">
                        <span class="vf-num">{expiryText(c())}</span>
                      </Row>
                    </Show>
                  </>
                )}
              </Show>
              <Show when={s.kept.label}>
                <Row k="Label">{s.kept.label}</Row>
              </Show>
              <Row k="Stored">
                <span class="u-chip">
                  <Ic i="i-lock" class="u-ic" />
                  Hub vault
                </span>
              </Row>
            </dl>
          </section>
        );
      }
      case "form": {
        const spec = s.spec;
        const kind = kindOf(spec.secret_kind);
        return (
          <section class="vf-card u-on-panel" data-state="form" aria-labelledby="vf-h">
            <Head title={spec.title || `Add ${KIND_NAMES[kind].toLowerCase()}`} />
            <Show when={spec.what}>
              <p class="vf-what">{spec.what}</p>
            </Show>
            <dl class="vf-kv">
              <Show when={spec.requester}>
                <Row k="Asked by">{spec.requester}</Row>
              </Show>
              <Row k="Saved as">
                <code class="vf-code">{spec.name}</code>
              </Row>
              <Row k="Kind">
                <span class="u-chip">{KIND_NAMES[kind]}</span>
              </Row>
              <Show when={spec.expires_at}>
                <Row k="Link">
                  <span class="vf-num">{expiresWords(spec.expires_at, now())}</span>
                </Row>
              </Show>
            </dl>
            <form
              class="vf-form"
              novalidate
              autocomplete={kind === "card" ? "on" : "off"}
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <div class="u-field vf-f">
                <label for="vf-label">
                  Label
                  <span class="vf-opt">Optional</span>
                </label>
                <div class="vf-box">
                  <input id="vf-label" class="u-input vf-in" data-u-plain="" value={label()} maxlength={80} autocomplete="off" readonly={busy()} onInput={(e) => setLabel(e.currentTarget.value)} />
                </div>
              </div>
              <TypedSecretFields kind={kind} fields={fieldSpecsOf(spec.fields)} id="vf" busy={busy()} onFilled={setFilled} handleRef={(h) => (fields = h)} onEnter={() => void send()} />
              <p class="u-note fault vf-err" role="alert" hidden={!err()}>
                <Ic i="i-fault" class="u-ic" />
                <span>{err()}</span>
              </p>
              <div class="vf-acts vf-send">
                <button type="submit" class="u-btn pri wide" aria-disabled={busy() || !filled() ? "true" : undefined} aria-busy={busy() ? "true" : undefined}>
                  <Ic i="i-lock" class="u-ic" />
                  <span>{busy() ? "Sending" : saveWord(kind)}</span>
                </button>
              </div>
            </form>
          </section>
        );
      }
    }
  };

  return (
    <div class={{ "vf-page": true, pd: true, phn: props.phone }} data-mode={props.mode}>
      <header class="vf-top">
        <span class="wmk vf-wmk" role="img" aria-label="pill.dev" innerHTML={LOCKUP} />
        <span class="vf-top-e">
          <Show when={hub()}>
            <span class="u-chip vf-hub" title="Hub">
              <Ic i="i-server" class="u-ic" />
              <code>{hub()}</code>
            </span>
          </Show>
          <span class="u-chip vf-e2e">
            <Ic i="i-shield" class="u-ic" />
            End-to-end encrypted
          </span>
        </span>
      </header>
      <main class="vf-main">{body()}</main>
      <footer class="vf-foot">
        <For each={["Single use", "Not kept by this page"]}>{(w) => <span class="u-chip">{w}</span>}</For>
      </footer>
    </div>
  );
}

export type { State as SecretFormState };
