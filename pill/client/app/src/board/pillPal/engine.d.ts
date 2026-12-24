// Types for engine.js (plain JavaScript, so the approved Studio's pal.js and the vendored three
// stay as they were drawn).
import type { Combo } from "./traits";
import type { HarnessId } from "./icons";

export interface RenderSpec {
  combo: Combo;
  harness: HarnessId | null;
  theme: "dark" | "light";
  /** The portrait picture's width and height, in device pixels. */
  w: number;
  h: number;
  /** The Crown Halo floats over the head (Window B); otherwise the body window (A). */
  halo: boolean;
  /** The small cut: heavier ink, larger eyes, no mouth (a pal 28 to 55px tall). */
  small: boolean;
  /** The floating mark's scale. */
  badge?: number;
  live?: boolean;
  /** Its turn about its feet (right is positive). */
  yaw?: number;
  /** Stands on a 2D UI edge (the Desk, an ask, a plinth card): a tight contact shadow. Off for a pal standing in the open. */
  edge?: boolean;
}

export interface Engine {
  readonly lost: boolean;
  render(spec: RenderSpec): Promise<Blob>;
  info(): { geometries: number; textures: number; programs: number; held: number };
  dispose(): void;
}

/** The shared renderer, or null when the page has no WebGL2. */
export function createEngine(opts?: { onLost?: () => void }): Engine | null;

/** The shared WebGL2 core (one context for the stills and the live stages). Opaque outside the engine. */
export interface Core {
  readonly lost: boolean;
  readonly refs: number;
  /** It draws in software (SwiftShader, llvmpipe): no GPU behind it. */
  readonly soft: boolean;
}
/** Whether a WebGL context draws in software (SwiftShader, llvmpipe, a software renderer). */
export function softwareGL(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean;
export function acquireCore(onLost?: () => void): Core | null;
export function releaseCore(core: Core | null, onLost?: () => void): void;
