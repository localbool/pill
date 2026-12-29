// The share card (UNIFIED_SPEC 7.13): "Share" opens the kit's wide sheet, "Share card": a picture of the range and,
// beside it or under it, what shapes it ("Size": Wide or Square; "Look": Dark or Light; "Hide handle"). The picture is
// one SVG string, so the preview and the PNG are the same drawing: the wordmark and "{handle}, last 30 days", the
// figure over "API list value", the three models that carried most with a bar and a share, a bar for each bucket, and
// four stats. No bar is orange: Signal is the lockup's alone. The PNG embeds Instrument Sans, is drawn at twice the
// size, and is shared as a file where the device can, else downloaded. A save that fails says so in the sheet, which
// stays open.

import { Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import onDark from "./pill-dev-wordmark-on-dark.svg?raw";
import onLight from "./pill-dev-wordmark-on-light.svg?raw";
import { Btn, Note, Seg, Sheet, Toggle } from "../kit";
import { GROUND, TONES, money, pct, splitMoney, tok } from "./price";
import { svgUrl } from "../md/imageRef";
import { saveFileData } from "../files/download";
import { getPlatform } from "../platform";
import "../i18n/catalogs/en/usage";
import { t } from "../i18n/t";

export interface ShareData {
  usd: number;
  /** "Last 30 days" */
  range: string;
  handle: string;
  top: Array<{ name: string; share: number; tone: number }>;
  series: Array<{ tone: number; values: number[] }>;
  first: string;
  last: string;
  tokens: number;
  cacheShare: number;
  /** The API list value a day (an hour, for 24 hours), on average. */
  perDay: number;
  /** "a day", or "an hour" for 24 hours. */
  per?: string;
  streak: number;
}

export type ShareFormat = "wide" | "square";
export type ShareMode = "ink" | "paper";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
/** The wordmark placed on the card: its own markup, its own size and place given once. */
function wordmark(svg: string, x: number, y: number, height: number): string {
  const open = svg.slice(0, svg.indexOf(">") + 1);
  const box = /viewBox="([^"]+)"/.exec(open)?.[1] ?? "0 0 679.71 252";
  const [, , w, h] = box.split(/\s+/).map(Number);
  const width = (height * (w || 679.71)) / (h || 252);
  const tag = open.replace(/\s(?:width|height|x|y)="[^"]*"/g, "").replace(/^<svg/, `<svg x="${x}" y="${y}" width="${width.toFixed(2)}" height="${height}"`);
  return tag + svg.slice(open.length);
}

let measure: CanvasRenderingContext2D | null = null;
function textWidth(text: string, size: number): number {
  measure ??= document.createElement("canvas").getContext("2d");
  if (!measure) return text.length * size * 0.55;
  measure.font = `600 ${size}px "Instrument Sans"`;
  return measure.measureText(text).width;
}
function fit(text: string, width: number, most: number): number {
  let size = most;
  while (size > 24 && textWidth(text, size) * 0.96 > width) size -= 2;
  return size;
}

/** The card as SVG text; `font` is Instrument Sans as a data URL for the PNG. */
export function shareSvg(d: ShareData, format: ShareFormat, mode: ShareMode, hide: boolean, font?: string): string {
  const wide = format === "wide";
  const [W, H, M] = wide ? [1200, 675, 72] : [1080, 1080, 72];
  const g = GROUND[mode];
  const tones = TONES[mode];
  const T = (x: number, y: number, text: string, size: number, o: { w?: number; fill?: string; anchor?: string; ls?: number } = {}) =>
    `<text x="${x}" y="${y}" font-size="${size}" font-weight="${o.w ?? 400}" fill="${o.fill ?? g.text}"${o.anchor ? ` text-anchor="${o.anchor}"` : ""}${o.ls ? ` letter-spacing="${o.ls}"` : ""}>${esc(text)}</text>`;
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Instrument Sans, sans-serif" style="font-variant-numeric:tabular-nums">`;
  if (font) s += `<style>@font-face{font-family:"Instrument Sans";src:url(${font}) format("woff2");font-weight:400 700}</style>`;
  s += `<rect width="${W}" height="${H}" fill="${g.bg}"/>`;
  s += wordmark((mode === "ink" ? onDark : onLight).trim(), M, M - 8, 40);
  s += T(W - M, M + 22, hide || !d.handle ? d.range : `${d.handle}, ${d.range.charAt(0).toLowerCase()}${d.range.slice(1)}`, 22, { fill: g.muted, anchor: "end" });

  const [whole, cents] = splitMoney(d.usd);
  const figY = wide ? 262 : 340;
  const fs = fit(whole + cents, wide ? 600 : W - 2 * M, wide ? 136 : 168);
  s += `<text x="${M - fs * 0.04}" y="${figY}" font-size="${fs}" font-weight="600" letter-spacing="${(-0.045 * fs).toFixed(1)}" fill="${g.text}">${esc(whole)}<tspan fill="${g.muted}">${esc(cents)}</tspan></text>`;
  s += T(M, figY + 48, t("usage.shareCard.apiListValue"), 26, { fill: g.muted, w: 500 });

  const mx = wide ? 760 : M;
  const mw = wide ? W - M - 760 : W - 2 * M;
  const my = wide ? 176 : figY + 150;
  const step = wide ? 54 : 58;
  d.top.slice(0, 3).forEach((m, i) => {
    const y = my + i * step;
    s += T(mx, y, m.name, 22, { w: 500 });
    s += T(mx + mw, y, pct(m.share), 22, { fill: g.muted, anchor: "end" });
    s += `<rect x="${mx}" y="${y + 12}" width="${mw}" height="8" rx="4" fill="${g.track}"/><rect x="${mx}" y="${y + 12}" width="${Math.max(8, mw * m.share).toFixed(1)}" height="8" rx="4" fill="${tones[Math.max(1, Math.min(4, m.tone))]}"/>`;
  });

  const cy = wide ? 388 : 720;
  const ch = wide ? 92 : 150;
  const cw = W - 2 * M;
  const buckets = d.series[0]?.values.length ?? 0;
  if (buckets > 0) {
    // A bar for each bucket, its total, in the text's own step: at most 24 thick, its free end rounded.
    const totals = Array.from({ length: buckets }, (_, i) => d.series.reduce((t, l) => t + (l.values[i] ?? 0), 0));
    const top = Math.max(1e-9, ...totals);
    const slot = cw / buckets;
    const bw = Math.max(1.5, Math.min(24, slot - Math.max(2, slot * 0.25)));
    let p = "";
    totals.forEach((v, i) => {
      if (v <= 0) return;
      const h = Math.max(1, (v / top) * ch);
      const x = M + i * slot + (slot - bw) / 2;
      const r = Math.min(4, bw / 2, h);
      p += `M${x.toFixed(2)} ${(cy + ch).toFixed(2)}V${(cy + ch - h + r).toFixed(2)}a${r} ${r} 0 0 1 ${r} ${-r}H${(x + bw - r).toFixed(2)}a${r} ${r} 0 0 1 ${r} ${r}V${(cy + ch).toFixed(2)}Z`;
    });
    if (p) s += `<path d="${p}" fill="${tones[1]}"/>`;
    s += T(M, cy + ch + 30, d.first, 18, { fill: g.muted });
    s += T(W - M, cy + ch + 30, d.last, 18, { fill: g.muted, anchor: "end" });
  }

  const stats: Array<[string, string]> = [
    [tok(d.tokens), t("usage.shareCard.tokens")],
    [pct(d.cacheShare), t("usage.shareCard.cache")],
    [money(d.perDay), d.per ?? t("usage.usage.day")],
    [String(d.streak), t("usage.shareCard.dayStreak")],
  ];
  const sy = wide ? 616 : 984;
  const sw = (W - 2 * M) / 4;
  stats.forEach(([v, k], i) => {
    s += T(M + i * sw, sy - 34, v, 36, { w: 600, ls: -0.6 });
    s += T(M + i * sw, sy, k, 20, { fill: g.muted });
  });
  return s + "</svg>";
}

function canShareFiles(): boolean {
  try {
    return !!navigator.canShare?.({ files: [new File([""], "card.png", { type: "image/png" })] });
  } catch {
    return false;
  }
}

async function fontUrl(): Promise<string> {
  const bytes = new Uint8Array(await (await fetch("/fonts/InstrumentSans-latin.woff2")).arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:font/woff2;base64,${btoa(bin)}`;
}

export async function sharePng(svg: string, format: ShareFormat): Promise<Blob> {
  const [W, H] = format === "wide" ? [1200, 675] : [1080, 1080];
  // A `data:` address, never a `blob:` one: no SVG ever has the app's origin (`md/imageRef.ts`).
  const url = svgUrl(new TextEncoder().encode(svg));
  const img = new Image();
  img.decoding = "sync";
  await new Promise((ok, fail) => {
    img.onload = ok;
    img.onerror = () => fail(new Error("the card could not be drawn"));
    img.src = url;
  });
  const canvas = document.createElement("canvas");
  canvas.width = W * 2;
  canvas.height = H * 2;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(2, 2);
  ctx.drawImage(img, 0, 0, W, H);
  return await new Promise<Blob>((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error("no image"))), "image/png"));
}

// For the tests: the card's drawing as the page draws it (never in a shipped build).
if (import.meta.env.DEV || (globalThis as { __PILL_TEST__?: unknown }).__PILL_TEST__ === true)
  (globalThis as unknown as { __pillShare: unknown }).__pillShare = { shareSvg, sharePng, fontUrl };

export function ShareCard(props: { open: boolean; onClose: () => void; data: ShareData; mode: ShareMode; file: string; range: string }): JSX.Element {
  const [format, setFormat] = createSignal<ShareFormat>("wide");
  const [mode, setMode] = createSignal<ShareMode>(props.mode);
  const [hide, setHide] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  // Drawn only while the sheet is open: closed, a live tick never rebuilds the card or measures its type (M-6).
  const svg = createMemo(() => (props.open ? shareSvg(props.data, format(), mode(), hide()) : ""));
  const shares = canShareFiles();
  const save = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const png = await sharePng(shareSvg(props.data, format(), mode(), hide(), await fontUrl()), format());
      const file = new File([png], `${props.file}-${format()}.png`, { type: "image/png" });
      // The app's own save where there is one; else the share sheet; else (or a tap too long ago for the sheet) the one
      // way every screen saves a file (`files/download.ts`), which holds it for the next tap on an iPhone or iPad.
      // A failure there says so in its own toast: never said twice.
      const keep = async () => void (await saveFileData({ data: png, name: file.name, mime: "image/png" }));
      if (!getPlatform().files.nativeSave && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] }).catch((err: unknown) => {
          // Put away by the person: nothing failed.
          if (err instanceof DOMException && err.name === "AbortError") return;
          if (err instanceof DOMException && err.name === "NotAllowedError") return keep();
          throw err;
        });
      } else await keep();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={props.open}
      title={t("usage.usage.shareCard")}
      wide
      class="uu-sheet"
      onClose={() => {
        setFailed(false);
        props.onClose();
      }}
      foot={
        <Btn kind="pri" icon={shares ? "i-upl" : "i-dl"} aria-busy={busy() ? "true" : undefined} aria-disabled={busy() ? "true" : undefined} onClick={() => !busy() && void save()}>
          {shares ? t("usage.shareCard.shareImage") : t("usage.shareCard.downloadImage")}
        </Btn>
      }
    >
      <div class="uu-sharing">
        <div class="uu-card" role="img" aria-label={t("usage.shareCard.shareCardPreviewApiList", { money: money(props.data.usd), range: props.range })} innerHTML={svg()} />
        <div class="uu-opts">
          <div class="uu-field">
            <h3 class="uu-field-h">{t("usage.shareCard.size")}</h3>
            <Seg label={t("usage.shareCard.size")} value={format()} options={[{ value: "wide", name: t("usage.shareCard.wide") }, { value: "square", name: t("usage.shareCard.square") }]} onChange={(v) => setFormat(v)} />
          </div>
          <div class="uu-field">
            <h3 class="uu-field-h">{t("usage.shareCard.look")}</h3>
            <Seg label={t("usage.shareCard.look")} value={mode()} options={[{ value: "ink", name: t("usage.shareCard.dark") }, { value: "paper", name: t("usage.shareCard.light") }]} onChange={(v) => setMode(v)} />
          </div>
          <Toggle label={t("usage.shareCard.hideHandle")} checked={hide()} onChange={(on) => setHide(on)} />
        </div>
        <Show when={failed()}>
          <div class="uu-why" role="alert">
            <Note fault>{t("usage.shareCard.imageWasNotSavedTry")}</Note>
          </div>
        </Show>
      </div>
    </Sheet>
  );
}
