// Making a signature: drawn with a finger, a pencil or a mouse, or typed and set in a script face. Drawn strokes go to
// the engine as vectors (`Ink::Strokes`); a typed name is set here on a canvas and goes as a picture. Then the Sign
// tool places it where the person drags (or taps) on the page.

import { For, Show, createSignal, onCleanup, onSettled } from "solid-js";
import { isImeComposing } from "../../kit/ime";
import { nameDir } from "../../hive/provenance";
import type { PdfEditController, PendingSignature } from "./pdfEditController";
import { addInkPoint, inkPath } from "./pdfEditModel";
import type { Point } from "./pdfTypes";
import { pullToClose } from "./pdfSheet";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

export const SCRIPT_FACES = [
  { id: "script", get label() { return t("deliverables.pdf.script"); }, css: '"Snell Roundhand", "Segoe Script", "Apple Chancery", "Brush Script MT", "URW Chancery L", cursive' },
  { id: "plain", get label() { return t("deliverables.pdf.plain"); }, css: 'var(--u-sans, ui-sans-serif), system-ui, sans-serif' },
] as const;

/**
 * `face` as the page reads it, its `var(…)`s put in: a canvas takes no `var()` in its `font` and keeps the 10px it
 * starts with. Read off an element in the page, as the pad's own buttons are.
 */
function familyOf(face: string): string {
  const probe = document.createElement("span");
  probe.style.fontFamily = face;
  document.body.append(probe);
  const family = getComputedStyle(probe).fontFamily;
  probe.remove();
  return family || "sans-serif";
}

/** A typed name set at 96px in `face`, at the weight the pad's buttons show it in (`--u-t-ui`'s), cropped to its ink: a
 *  PNG and its width over height. */
export function typedSignature(name: string, face: string, ink = "#14214f"): PendingSignature | null {
  if (typeof document === "undefined" || !name.trim()) return null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const font = `500 96px ${familyOf(face)}`;
  ctx.font = font;
  const m = ctx.measureText(name);
  const w = Math.ceil(m.width + 48);
  const h = Math.ceil((m.actualBoundingBoxAscent || 72) + (m.actualBoundingBoxDescent || 24) + 32);
  canvas.width = w;
  canvas.height = h;
  ctx.font = font;
  ctx.fillStyle = ink;
  ctx.textBaseline = "alphabetic";
  // From its left edge, in the name's own direction ("محمد ع." ends with its full stop on the left), in any app.
  ctx.textAlign = "left";
  ctx.direction = nameDir(name);
  ctx.fillText(name, 24, 16 + (m.actualBoundingBoxAscent || 72));
  const png = canvas.toDataURL("image/png").split(",")[1] ?? "";
  if (!png) return null;
  return { ink: { kind: "image", png_base64: png }, aspect: w / h };
}

/** Drawn strokes (pad pixels) as the engine's ink, with their box's width over height. */
export function drawnSignature(strokes: Point[][], pad: [number, number]): PendingSignature | null {
  const kept = strokes.filter((s) => s.length > 1);
  const pts = kept.flat();
  if (pts.length < 2) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const w = Math.max(1, Math.max(...xs) - Math.min(...xs));
  const h = Math.max(1, Math.max(...ys) - Math.min(...ys));
  return { ink: { kind: "strokes", strokes: kept, pad, width: 2.5 }, aspect: Math.max(0.5, Math.min(8, w / h)) };
}

export function PdfSignaturePad(props: { ctl: PdfEditController }) {
  const c = props.ctl;
  const [mode, setMode] = createSignal<"draw" | "type">("draw", { ownedWrite: true });
  const [strokes, setStrokes] = createSignal<Point[][]>([], { ownedWrite: true });
  const [name, setName] = createSignal("", { ownedWrite: true });
  const [face, setFace] = createSignal<string>(SCRIPT_FACES[0].css, { ownedWrite: true });
  let pad: HTMLDivElement | undefined;
  let dialog: HTMLDivElement | undefined;
  let drawingNow = false;

  const close = () => c.setPadOpen(false);
  const padSize = (): [number, number] => {
    const r = pad?.getBoundingClientRect();
    return [Math.round(r?.width ?? 480), Math.round(r?.height ?? 180)];
  };
  const at = (e: PointerEvent): Point => {
    const r = pad!.getBoundingClientRect();
    return [Math.round((e.clientX - r.left) * 10) / 10, Math.round((e.clientY - r.top) * 10) / 10];
  };
  const ready = () => (mode() === "draw" ? strokes().some((s) => s.length > 1) : name().trim().length > 0);
  const use = () => {
    const sig = mode() === "draw" ? drawnSignature(strokes(), padSize()) : typedSignature(name().trim(), face());
    if (!sig) return;
    c.setSignature(sig);
    c.setTool("sign");
    close();
  };

  onSettled(() => {
    const prev = document.activeElement as HTMLElement | null;
    dialog?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (e.key === "Tab" && dialog) {
        const list = [...dialog.querySelectorAll<HTMLElement>("button:not(:disabled), input, [tabindex='0']")];
        if (list.length === 0) return;
        const first = list[0]!;
        const last = list[list.length - 1]!;
        if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
        else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
      }
    };
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      prev?.focus?.();
    };
  });
  onCleanup(() => (drawingNow = false));
  // On a phone the pad is a bottom sheet: pulled down from its grab bar or head, it closes.
  onSettled(() => (dialog ? pullToClose(dialog, ".pdfe-dialog-head", close) : undefined));

  return (
    <div class="pdfe-scrim" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div class="pdfe-dialog" role="dialog" aria-modal="true" aria-labelledby="pdfe-sign-title" ref={(el) => (dialog = el)}>
        <span class="pdfe-grab" aria-hidden="true" />
        <header class="pdfe-dialog-head">
          <h2 id="pdfe-sign-title">{t("deliverables.pdf.yourSignature")}</h2>
          <div class="pdfe-seg" role="tablist" aria-label={t("deliverables.pdf.howToSign")}>
            <For each={[{ id: "draw", label: t("deliverables.pdf.drawIt") }, { id: "type", label: t("deliverables.pdf.typeIt") }] as const}>
              {(m) => (
                <button type="button" role="tab" class="pdfe-chip" aria-selected={mode() === m.id ? "true" : "false"} data-autofocus={m.id === "draw" ? "" : undefined} onClick={() => setMode(m.id)}>
                  {m.label}
                </button>
              )}
            </For>
          </div>
        </header>
        <Show
          when={mode() === "draw"}
          fallback={
            <div class="pdfe-type">
              <label class="pdfe-type-field">
                <span class="dla-vh">{t("deliverables.pdf.yourName")}</span>
                <input type="text" placeholder={t("deliverables.pdf.yourName")} autocomplete="name" value={name()} onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && !isImeComposing(e) && ready() && use()} />
              </label>
              <div class="pdfe-seg" role="radiogroup" aria-label={t("deliverables.pdf.style")}>
                <For each={SCRIPT_FACES}>
                  {(f) => (
                    <button type="button" role="radio" class="pdfe-chip pdfe-face" aria-checked={face() === f.css ? "true" : "false"} style={{ "font-family": f.css }} onClick={() => setFace(f.css)}>
                      {name().trim() || f.label}
                    </button>
                  )}
                </For>
              </div>
            </div>
          }
        >
          <div
            class="pdfe-pad"
            ref={(el) => (pad = el)}
            role="img"
            aria-label={t("deliverables.pdf.padSaid")}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              drawingNow = true;
              pad?.setPointerCapture?.(e.pointerId);
              setStrokes([...strokes(), [at(e)]]);
              e.preventDefault();
            }}
            onPointerMove={(e) => {
              if (!drawingNow) return;
              const all = strokes();
              const last = all.at(-1) ?? [];
              setStrokes([...all.slice(0, -1), addInkPoint(last, at(e))]);
            }}
            onPointerUp={() => (drawingNow = false)}
            onPointerCancel={() => (drawingNow = false)}
          >
            <svg aria-hidden="true">
              <For each={strokes()}>{(s) => <path d={inkPath(s)} />}</For>
            </svg>
            <span class="pdfe-pad-line" aria-hidden="true" />
          </div>
        </Show>
        <footer class="pdfe-dialog-foot">
          <Show when={mode() === "draw"}>
            <button type="button" class="dlv-btn" disabled={strokes().length === 0} onClick={() => setStrokes([])}>
              {t("deliverables.sheet.clear")}
            </button>
          </Show>
          <span class="pdfe-grow" />
          <button type="button" class="dlv-btn" onClick={close}>
            {t("deliverables.cancel")}
          </button>
          <button type="button" class="dlv-btn is-primary" disabled={!ready()} onClick={use}>
            {t("deliverables.pdf.useSignature")}
          </button>
        </footer>
      </div>
    </div>
  );
}
