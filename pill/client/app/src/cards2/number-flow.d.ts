// NumberFlow's own element (`number-flow`), as JSX knows it.
import type {} from "@solidjs/web/jsx-runtime";

declare module "@solidjs/web/jsx-runtime" {
  namespace JSX {
    interface IntrinsicElements {
      "number-flow": HTMLAttributes<HTMLElement>;
    }
  }
}
