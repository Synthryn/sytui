import { cn } from "../../jsx/class-names.ts";
import { createContext, createElement, useContext, type ReactElement } from "react";
import { useLocale } from "./i18n.ts";
import { percent } from "./color.ts";
import { usePixelRoute } from "./route.ts";
import { useMotionFrame } from "./motion.ts";
import { useAscii } from "../../react/root-context.ts";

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
  /** Adds to the fill colour classes. */
  fillClassName?: string;
}

// The border tone, not the muted one: the empty part has to show where the bar ends.
const BAR_TRACK_CLASS_NAME = "bg-border";
const BAR_FILL_CLASS_NAME = "text-primary bg-border";
const ASCII_FILL_CLASS_NAME = "font-mono text-primary";
const ASCII_REST_CLASS_NAME = "font-mono text-muted-foreground";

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
  const ascii = useAscii() || glyphs === "ascii";
  const rtl = useLocale().direction === "rtl";
  const pixel = usePixelRoute() && !ascii;
  const segment = Math.max(1, Math.floor(barWidth / 4));
  const { frame, probe } = useMotionFrame(percentage === undefined);
  // Starts centred, then bounces between the ends a cell at a time.
  const range = Math.max(0, barWidth - segment);
  const step = (Math.floor(range / 2) + frame) % Math.max(1, 2 * range);
  const before = step > range ? 2 * range - step : step;
  if (pixel) {
    // Layout rounds widths to whole cells, so a value is painted by scaling a full-width fill.
    const extent =
      percentage === undefined
        ? {
            [rtl ? "right" : "left"]: percent(before / barWidth),
            width: percent(segment / barWidth),
          }
        : {
            left: "0%",
            width: "100%",
            scale: `${String(percentage / 100)} 1`,
            transformOrigin: rtl ? "100% 50%" : "0% 50%",
          };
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
          className: cn(
            "absolute top-0 left-0 right-0 bottom-0 rounded-full",
            BAR_TRACK_CLASS_NAME,
            props.className,
          ),
        }),
        createElement("div", {
          className: cn(
            "absolute top-0 h-full rounded-full",
            PIXEL_FILL_CLASS_NAME,
            props.fillClassName,
          ),
          style: extent,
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
        : trackGlyphs(percentage / 100, barWidth, ascii ? "ascii" : "block");
  const lead = percentage === undefined ? (ascii ? "-" : " ").repeat(before) : "";
  const restClass = cn(ascii ? ASCII_REST_CLASS_NAME : BAR_TRACK_CLASS_NAME, props.className);
  const fillClass = cn(ascii ? ASCII_FILL_CLASS_NAME : BAR_FILL_CLASS_NAME, props.fillClassName);
  const parts = [
    createElement("span", { key: "lead", className: restClass }, lead),
    createElement("span", { key: "fill", className: fillClass }, filled),
    createElement("span", { key: "rest", className: restClass }, rest),
  ];
  return createElement(
    "div",
    { ...(props.id === undefined ? {} : { id: props.id }), className: "flex flex-row" },
    ...(rtl ? parts.toReversed() : parts),
    probe,
  );
}
