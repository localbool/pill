// Video.js 10's custom elements (`@videojs/html`) as JSX knows them: `<video-player>` holds the player's state and
// `<video-skin>` draws its controls around the `<video>` inside. Both take the plain HTML attributes (`class`, `style`).
import type {} from "@solidjs/web/jsx-runtime";

declare module "@solidjs/web/jsx-runtime" {
  namespace JSX {
    interface IntrinsicElements {
      "video-player": HTMLAttributes<HTMLElement>;
      "video-skin": HTMLAttributes<HTMLElement>;
    }
  }
}
