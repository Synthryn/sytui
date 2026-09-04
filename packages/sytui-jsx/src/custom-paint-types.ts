import type { CustomPaintNode } from "@sytui/core";

import type { UIChild, UICommonProps } from "./types.ts";

/** Serializable identity retained in a JSX CustomPaint element. */
export interface CustomPaintReference {
  readonly id: string;
  readonly revision: string;
}

/** A CustomPaint node stays outside the serializable element props. */
export interface CustomPaintProps extends UICommonProps {
  readonly children?: UIChild;
  readonly node?: CustomPaintNode | null;
  readonly reference?: CustomPaintReference | null;
  /** Render the declared cell fallback instead of submitting rich PaintIR. */
  readonly forceCell?: boolean;
}
