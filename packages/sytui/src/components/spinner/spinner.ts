import { useLocale } from "../shared/i18n.ts";
import { defineStrings } from "../shared/strings.ts";
import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useRefProp } from "../shared/utils.ts";
import { toIntrinsicProps, useRenderProps } from "../shared/props-render.ts";
import { useMotionFrame } from "../shared/motion.ts";

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

const spinnerString = defineStrings("spinner", {
  en: { loading: "Loading" },
  de: { loading: "Wird geladen" },
  ja: { loading: "読み込み中" },
  he: { loading: "טוען" },
});

export interface SpinnerProps {
  className?: string;
  /** Default `"Loading"`. */
  "aria-label"?: string;
  ref?: Ref<DirectHandle>;
}

/** The turning glyph alone, for a control that already says it is busy. Hidden from readers. */
export function SpinnerGlyph(props: { className: string }): ReactElement {
  const { frame, probe } = useMotionFrame(true);
  return createElement(
    "div",
    { className: props.className, "aria-hidden": true },
    createElement("span", null, FRAMES[frame % FRAMES.length]),
    probe,
  );
}

/** Work of unknown length: a one-cell glyph that turns every 80 ms, still under reduced motion. */
export function Spinner(props: SpinnerProps): ReactElement {
  const { locale } = useLocale();
  const { frame, probe } = useMotionFrame(true);
  const refProp = useRefProp(props);
  const resolved = useRenderProps({
    className: props.className,
    values: {},
    defaultClassName: "flex flex-row shrink-0 text-foreground",
  });
  return createElement(
    "div",
    toIntrinsicProps({
      ...resolved,
      ...refProp,
      role: "progressbar",
      "aria-label": props["aria-label"] ?? spinnerString(locale, "loading"),
      children: [createElement("span", { key: "glyph" }, FRAMES[frame % FRAMES.length]), probe],
    }),
  );
}
