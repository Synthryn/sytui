import {
  createContext,
  createElement,
  useContext,
  type CSSProperties,
  type ReactElement,
} from "react";
import type { SliderState } from "react-stately/useSliderState";
import { percent } from "../shared/color.ts";
import { PARTIAL_BLOCKS } from "../shared/bar-track.ts";

/**
 * The cells a thumb travels along a horizontal track on cells with the default look, where the
 * thumb is drawn to an eighth of a cell; `null` for every other track, and before it is measured.
 */
export const ThumbTravelContext = createContext<number | null>(null);

/** What a side of the thumb shows: the fill, the disabled fill or the bare track. */
export type ThumbSide = "fill" | "disabled-fill" | "track";
export type ThumbTone = "foreground" | "ring" | "disabled";

/** The thumb colour behind a glyph of the side before it, which fills from the left. */
const BEFORE: Readonly<Record<ThumbTone, Readonly<Record<ThumbSide, string>>>> = {
  foreground: {
    fill: "text-primary bg-foreground",
    "disabled-fill": "text-border bg-foreground",
    track: "text-muted bg-foreground",
  },
  ring: {
    fill: "text-primary bg-ring",
    "disabled-fill": "text-border bg-ring",
    track: "text-muted bg-ring",
  },
  disabled: {
    fill: "text-primary bg-muted-foreground",
    "disabled-fill": "text-border bg-muted-foreground",
    track: "text-muted bg-muted-foreground",
  },
};

/** The thumb colour as the glyph, over the side after it. */
const AFTER: Readonly<Record<ThumbTone, Readonly<Record<ThumbSide, string>>>> = {
  foreground: {
    fill: "text-foreground bg-primary",
    "disabled-fill": "text-foreground bg-border",
    track: "text-foreground bg-muted",
  },
  ring: {
    fill: "text-ring bg-primary",
    "disabled-fill": "text-ring bg-border",
    track: "text-ring bg-muted",
  },
  disabled: {
    fill: "text-muted-foreground bg-primary",
    "disabled-fill": "text-muted-foreground bg-border",
    track: "text-muted-foreground bg-muted",
  },
};

/** The two cells of a thumb that stands `eighths` (1 to 7) of a cell right of a whole column. */
function splitThumb(
  eighths: number,
  tone: ThumbTone,
  left: ThumbSide,
  right: ThumbSide,
): ReactElement[] {
  const glyph = PARTIAL_BLOCKS[eighths - 1];
  return [
    createElement("span", { key: "left", className: BEFORE[tone][left] }, glyph),
    createElement("span", { key: "right", className: AFTER[tone][right] }, glyph),
  ];
}

export interface ThumbPlacementInput {
  state: SliderState;
  index: number;
  horizontal: boolean;
  mirrored: boolean;
  isSliderDisabled: boolean;
  tone: ThumbTone;
  /** The thumb has the default look, so it may be split over two cells. */
  plain: boolean;
}

export interface ThumbPlacement {
  position: CSSProperties;
  /** The two cells of a thumb between columns; `null` while it stands on one. */
  split: ReactElement[] | null;
}

/** Where the thumb at `index` stands on its track, to an eighth of a cell where the track allows. */
export function useThumbPlacement(input: ThumbPlacementInput): ThumbPlacement {
  const { state, index, horizontal, mirrored, isSliderDisabled, tone, plain } = input;
  const travel = useContext(ThumbTravelContext);
  const along = state.getThumbPercent(index);
  if (travel === null || !plain) {
    return {
      position: horizontal
        ? { [mirrored ? "right" : "left"]: percent(along) }
        : { top: percent(1 - along) },
      split: null,
    };
  }
  const eighths = Math.round((mirrored ? 1 - along : along) * travel * 8);
  const between = eighths % 8;
  // A mirrored track's box starts one column in.
  const position = { left: `${String(Math.floor(eighths / 8) - (mirrored ? 1 : 0))}ch` };
  if (between === 0) return { position, split: null };
  // The fill runs from the start to one thumb, or between the outer thumbs of a range.
  const sideOf = (side: "below" | "above"): ThumbSide => {
    const all = state.values.map((_, at) => state.getThumbPercent(at));
    const filled =
      side === "below"
        ? all.length === 1 || along > Math.min(...all)
        : all.length > 1 && along < Math.max(...all);
    if (!filled) return "track";
    return isSliderDisabled ? "disabled-fill" : "fill";
  };
  const split = splitThumb(
    between,
    tone,
    sideOf(mirrored ? "above" : "below"),
    sideOf(mirrored ? "below" : "above"),
  );
  return { position, split };
}
