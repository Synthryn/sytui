import { createContext, createElement, useContext, type ReactElement } from "react";
import { useLocale } from "./i18n.ts";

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
  /** Replaces the track colour classes. */
  className?: string;
  /** Replaces the fill colour classes. */
  fillClassName?: string;
}

export const BAR_TRACK_CLASS_NAME = "bg-muted";
export const BAR_FILL_CLASS_NAME = "text-primary bg-muted";
const ASCII_REST_CLASS_NAME = "text-muted-foreground";

/**
 * The track and fill of the enclosing gauge, drawn cell-accurately. An indeterminate gauge shows
 * a fixed segment (no animation). Compose it with `Label` inside a `children` function.
 */
export function BarTrack(props: BarTrackProps): ReactElement {
  const { percentage, barWidth, glyphs } = useContext(BarContext);
  const ascii = glyphs === "ascii";
  const rtl = useLocale().direction === "rtl";
  const segment = Math.max(1, Math.floor(barWidth / 4));
  const before = Math.floor((barWidth - segment) / 2);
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
  const trackClass = props.className ?? BAR_TRACK_CLASS_NAME;
  const restClass = ascii ? ASCII_REST_CLASS_NAME : trackClass;
  const parts = [
    createElement("text", { key: "lead", className: restClass }, lead),
    createElement(
      "text",
      { key: "fill", className: props.fillClassName ?? BAR_FILL_CLASS_NAME },
      filled,
    ),
    createElement("text", { key: "rest", className: restClass }, rest),
  ];
  return createElement(
    "view",
    { ...(props.id === undefined ? {} : { id: props.id }), className: "flex flex-row" },
    ...(rtl ? parts.toReversed() : parts),
  );
}
