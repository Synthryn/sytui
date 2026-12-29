import { createContext, createElement, useContext, type ReactElement } from "react";
import { useLocale } from "./i18n.ts";
import { percent } from "./color.ts";
import { usePixelRoute } from "./route.ts";
import { cn } from "../../jsx/class-names.ts";
import { useMotionFrame } from "./motion.ts";
import { useNoColor } from "../../react/root-context.ts";

/** The glyphs of 1/8 to 7/8 of a cell, filling from the left. */
export const PARTIAL_BLOCKS = ["▏", "▎", "▍", "▌", "▋", "▊", "▉"] as const;

/**
 * The glyphs of a track `width` cells wide filled to `fraction` (0..1): `filled` is painted in the
 * fill colour, `rest` in the track colour. Block glyphs fill to 1/8 of a cell; ASCII rounds to a cell.
 */
export function trackGlyphs(
  fraction: number,
  width: number,
  glyphs: "block" | "ascii" = "block",
): { filled: string; rest: string } {
  const cells = Math.max(0, Math.floor(width));
  const clamped = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
  if (glyphs === "ascii") {
    const full = Math.round(clamped * cells);
    return { filled: "#".repeat(full), rest: "-".repeat(cells - full) };
  }
  const eighths = Math.round(clamped * cells * 8);
  const full = Math.floor(eighths / 8);
  const remainder = eighths % 8;
  const partial = remainder === 0 ? "" : (PARTIAL_BLOCKS[remainder - 1] ?? "");
  return {
    filled: "█".repeat(full) + partial,
    rest: " ".repeat(cells - full - (partial === "" ? 0 : 1)),
  };
}

/** Whole-cell glyphs: a right-to-left track fills from the right, and the partial glyphs only fill from the left. */
function wholeCells(fraction: number, width: number): { filled: string; rest: string } {
  const { filled, rest } = trackGlyphs(fraction, width, "ascii");
  return { filled: "█".repeat(filled.length), rest: " ".repeat(rest.length) };
}

export interface BarValue {
  percentage: number | undefined;
  barWidth: number;
  glyphs: "block" | "ascii";
}

export const BarContext = createContext<BarValue>({
  percentage: 0,
  barWidth: 20,
  glyphs: "block",
});

export interface BarTrackProps {
  id?: string;
  /** Adds to the track colour classes. */
  className?: string;
  /** Replaces the fill colour classes. */
  fillClassName?: string;
}

/** `border` keeps the unfilled part visible on the page and on a card in both themes. */
const BAR_TRACK_CLASS_NAME = "bg-border";
const BAR_FILL_CLASS_NAME = "text-primary bg-border";
const ASCII_REST_CLASS_NAME = "text-muted-foreground";
/** The fill colour behind a glyph of the track colour: the first cell of a segment between columns. */
const BAR_LEAD_CLASS_NAME = "text-border bg-primary";
/** Eighths of a cell the indeterminate segment slides each motion frame: half a cell. */
const SLIDE_EIGHTHS = 4;

/**
 * The Kitty route squashes one row to a quarter at paint time (layout stays in whole cells) into a
 * thin rail with a rounded fill, like the Slider's. There `className` colours the rail and
 * `fillClassName` paints the fill's background.
 */
const PIXEL_TRACK_CLASS_NAME = "relative h-[16px]";
const PIXEL_RAIL_CLASS_NAME = "absolute top-0 left-0 right-0 bottom-0 scale-y-[0.25]";
const PIXEL_FILL_CLASS_NAME = "bg-primary";

/**
 * Where an indeterminate segment with `room` cells to move in stands: it starts centred and bounces
 * between the ends, by eighths of a cell when `smooth` (block glyphs in the default colours) and a
 * cell at a time otherwise.
 */
function slideAt(frame: number, room: number, smooth: boolean) {
  const range = Math.max(0, room) * (smooth ? 8 : 1);
  const centre = smooth ? Math.floor(range / 16) * 8 : Math.floor(range / 2);
  const step = (centre + frame * (smooth ? SLIDE_EIGHTHS : 1)) % Math.max(1, 2 * range);
  const at = step > range ? 2 * range - step : step;
  return smooth ? { before: Math.floor(at / 8), between: at % 8 } : { before: at, between: 0 };
}

/** An indeterminate segment that stands `between` eighths of a cell right of column `before`. */
function slidingSegment(
  id: string | undefined,
  at: { before: number; between: number; segment: number; barWidth: number },
  probe: ReactElement | null,
): ReactElement {
  const { before, between, segment, barWidth } = at;
  const glyph = PARTIAL_BLOCKS[between - 1] ?? "";
  return createElement(
    "div",
    { ...(id === undefined ? {} : { id }), className: "flex flex-row" },
    createElement("span", { key: "lead", className: BAR_TRACK_CLASS_NAME }, " ".repeat(before)),
    createElement("span", { key: "head", className: BAR_LEAD_CLASS_NAME }, glyph),
    createElement(
      "span",
      { key: "fill", className: BAR_FILL_CLASS_NAME },
      `${"█".repeat(segment - 1)}${glyph}`,
    ),
    createElement(
      "span",
      { key: "rest", className: BAR_TRACK_CLASS_NAME },
      " ".repeat(Math.max(0, barWidth - segment - before - 1)),
    ),
    probe,
  );
}

/**
 * The track and fill of the enclosing gauge, drawn cell-accurately. An indeterminate gauge shows
 * a segment that moves to and fro, still under reduced motion. Compose it with `Label` inside a `children` function.
 */
export function BarTrack(props: BarTrackProps): ReactElement {
  const { percentage, barWidth, glyphs } = useContext(BarContext);
  const ascii = glyphs === "ascii";
  const rtl = useLocale().direction === "rtl";
  const pixel = usePixelRoute() && !ascii;
  const segment = Math.max(1, Math.floor(barWidth / 4));
  const { frame, probe } = useMotionFrame(percentage === undefined);
  // The glyphs between columns need colour and fill from the left only.
  const noColor = useNoColor();
  const smooth =
    !ascii &&
    !pixel &&
    !rtl &&
    !noColor &&
    props.className === undefined &&
    props.fillClassName === undefined;
  const { before, between } = slideAt(frame, barWidth - segment, smooth);
  if (pixel) {
    const start = percentage === undefined ? before / barWidth : 0;
    const span = percentage === undefined ? segment / barWidth : percentage / 100;
    return createElement(
      "div",
      {
        ...(props.id === undefined ? {} : { id: props.id }),
        className: PIXEL_TRACK_CLASS_NAME,
        style: { width: `${String(barWidth)}ch` },
      },
      createElement(
        "div",
        { className: PIXEL_RAIL_CLASS_NAME },
        createElement("div", {
          className: `absolute top-0 left-0 right-0 bottom-0 rounded-full ${cn(BAR_TRACK_CLASS_NAME, props.className)}`,
        }),
        createElement("div", {
          className: `absolute top-0 h-full rounded-full ${props.fillClassName ?? PIXEL_FILL_CLASS_NAME}`,
          style: { [rtl ? "right" : "left"]: percent(start), width: percent(span) },
        }),
      ),
      probe,
    );
  }
  if (percentage === undefined && between > 0) {
    return slidingSegment(props.id, { before, between, segment, barWidth }, probe);
  }
  // Indeterminate: a centred segment of the same glyphs a determinate fill uses.
  const { filled, rest } =
    percentage === undefined
      ? {
          filled: (ascii ? "#" : "█").repeat(segment),
          rest: (ascii ? "-" : " ").repeat(Math.max(0, barWidth - segment - before)),
        }
      : rtl && !ascii
        ? wholeCells(percentage / 100, barWidth)
        : trackGlyphs(percentage / 100, barWidth, glyphs);
  const lead = percentage === undefined ? (ascii ? "-" : " ").repeat(before) : "";
  const trackClass = cn(BAR_TRACK_CLASS_NAME, props.className);
  const restClass = ascii ? ASCII_REST_CLASS_NAME : trackClass;
  const parts = [
    createElement("span", { key: "lead", className: restClass }, lead),
    createElement(
      "span",
      { key: "fill", className: props.fillClassName ?? BAR_FILL_CLASS_NAME },
      filled,
    ),
    createElement("span", { key: "rest", className: restClass }, rest),
  ];
  return createElement(
    "div",
    { ...(props.id === undefined ? {} : { id: props.id }), className: "flex flex-row" },
    ...(rtl ? parts.toReversed() : parts),
    probe,
  );
}
