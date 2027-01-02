import { cn } from "../../jsx/class-names.ts";
import { createContext, createElement, useContext, type ReactElement } from "react";
import { useLocale } from "./i18n.ts";
import { percent } from "./color.ts";
import { usePixelRoute } from "./route.ts";
import { useMotionFrame } from "./motion.ts";
import { useAscii, useFewColors, useNoColor } from "../../react/root-context.ts";

/** The glyphs of 1/8 to 7/8 of a cell, filling from the left. */
export const PARTIAL_BLOCKS = ["▏", "▎", "▍", "▌", "▋", "▊", "▉"] as const;

/** The glyphs of 1/8 to all of a cell, filling from the bottom. */
export const LOWER_BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const;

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
  /** Adds to the fill colour classes. */
  fillClassName?: string;
}

// Fainter than the border tone, so that the empty part is not taken for the filled one, yet shows
// where the bar ends. In 16 colours such a tone is the page's: there the border stays.
const BAR_TRACK = {
  track: "bg-secondary",
  fill: "text-primary bg-secondary",
  /** The fill colour behind a glyph of the track colour: the first cell of a segment between columns. */
  lead: "text-secondary bg-primary",
} as const;
const FEW_COLORS_BAR_TRACK = {
  track: "bg-border",
  fill: "text-primary bg-border",
  lead: "text-border bg-primary",
} as const;
const ASCII_FILL_CLASS_NAME = "font-mono text-primary";
const ASCII_REST_CLASS_NAME = "font-mono text-muted-foreground";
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
  at: {
    before: number;
    between: number;
    segment: number;
    barWidth: number;
    colors: typeof BAR_TRACK | typeof FEW_COLORS_BAR_TRACK;
  },
  probe: ReactElement | null,
): ReactElement {
  const { before, between, segment, barWidth, colors } = at;
  const glyph = PARTIAL_BLOCKS[between - 1] ?? "";
  return createElement(
    "div",
    { ...(id === undefined ? {} : { id }), className: "flex flex-row" },
    createElement("span", { key: "lead", className: colors.track }, " ".repeat(before)),
    createElement("span", { key: "head", className: colors.lead }, glyph),
    createElement(
      "span",
      { key: "fill", className: colors.fill },
      `${"█".repeat(segment - 1)}${glyph}`,
    ),
    createElement(
      "span",
      { key: "rest", className: colors.track },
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
  const ascii = useAscii() || glyphs === "ascii";
  const rtl = useLocale().direction === "rtl";
  const pixel = usePixelRoute() && !ascii;
  const segment = Math.max(1, Math.floor(barWidth / 4));
  const { frame, probe } = useMotionFrame(percentage === undefined);
  // The glyphs between columns need colour and fill from the left only.
  const noColor = useNoColor();
  const colors = useFewColors() ? FEW_COLORS_BAR_TRACK : BAR_TRACK;
  const smooth =
    !ascii &&
    !pixel &&
    !rtl &&
    !noColor &&
    props.className === undefined &&
    props.fillClassName === undefined;
  const { before, between } = slideAt(frame, barWidth - segment, smooth);
  if (pixel) {
    // Layout rounds widths to whole cells, so a value is painted by scaling a full-width fill.
    // The engine scales about the centre only: the translation puts the start edge back.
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
            translate: `${String((rtl ? 100 - percentage : percentage - 100) / 2)}% 0`,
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
            colors.track,
            props.className,
          ),
        }),
        // A fill scaled to nothing still leaves marks, so an empty bar has none.
        percentage === 0
          ? null
          : createElement("div", {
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
  if (percentage === undefined && between > 0) {
    return slidingSegment(props.id, { before, between, segment, barWidth, colors }, probe);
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
  // Without colour the track's fill is gone: a light line shows how far the bar goes.
  const bare = (text: string): string => (noColor ? text.replaceAll(" ", "─") : text);
  const restClass = cn(ascii ? ASCII_REST_CLASS_NAME : colors.track, props.className);
  const fillClass = cn(ascii ? ASCII_FILL_CLASS_NAME : colors.fill, props.fillClassName);
  const parts = [
    createElement("span", { key: "lead", className: restClass }, bare(lead)),
    createElement("span", { key: "fill", className: fillClass }, filled),
    createElement("span", { key: "rest", className: restClass }, bare(rest)),
  ];
  return createElement(
    "div",
    { ...(props.id === undefined ? {} : { id: props.id }), className: "flex flex-row" },
    ...parts,
    probe,
  );
}
