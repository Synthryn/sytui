import { createContext, createElement, useContext, type ReactElement } from "react";
import { useLocale } from "./i18n.ts";
import { percent } from "./color.ts";
import { usePixelRoute } from "./route.ts";
import { cn } from "../../jsx/class-names.ts";
import { useMotionFrame } from "./motion.ts";

/** The glyphs of 1/8 to 7/8 of a cell, filling from the left. */
const PARTIAL = ["▏", "▎", "▍", "▌", "▋", "▊", "▉"] as const;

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
  const partial = remainder === 0 ? "" : (PARTIAL[remainder - 1] ?? "");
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

const BAR_TRACK_CLASS_NAME = "bg-muted";
const BAR_FILL_CLASS_NAME = "text-primary bg-muted";
const ASCII_REST_CLASS_NAME = "text-muted-foreground";

/**
 * The Kitty route squashes one row to a quarter at paint time (layout stays in whole cells) into a
 * thin rail with a rounded fill, like the Slider's. There `className` colours the rail and
 * `fillClassName` paints the fill's background.
 */
const PIXEL_TRACK_CLASS_NAME = "relative h-[16px]";
const PIXEL_RAIL_CLASS_NAME = "absolute top-0 left-0 right-0 bottom-0 scale-y-[0.25]";
const PIXEL_FILL_CLASS_NAME = "bg-primary";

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
  // Starts centred, then bounces between the ends a cell at a time.
  const range = Math.max(0, barWidth - segment);
  const step = (Math.floor(range / 2) + frame) % Math.max(1, 2 * range);
  const before = step > range ? 2 * range - step : step;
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
