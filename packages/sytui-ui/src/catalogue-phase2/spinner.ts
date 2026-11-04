import { View as NativeView, type UICommonProps, type UIElement } from "@sytui/jsx";
import { fraction, mergeLayout } from "../component-helpers.ts";
import { cleanProps } from "../component-utils.ts";
import type { CatalogueComponent } from "../component-types.ts";
import { Text } from "../controls.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "../theme.ts";
import { boundedText } from "../catalogue-phase2-shared.ts";
import { MAX_PHASE2_LABEL_LENGTH } from "./shared.ts";

/** A deterministic spinner frame; hosts can rerender with a new frame index. */
export interface SpinnerProps extends UICommonProps {
  readonly label?: string;
  readonly active?: boolean;
  readonly frame?: number;
  readonly frames?: string;
}

export const Spinner: CatalogueComponent<SpinnerProps> = (props: SpinnerProps): UIElement => {
  const {
    children,
    className: sourceClassName,
    label: sourceLabel = "loading",
    active = true,
    frame = 0,
    frames = "|/-\\",
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_PHASE2_LABEL_LENGTH, "loading");
  const safeFrames = boundedText(frames, 64, "|");
  const frameValues = Array.from(safeFrames);
  const marker = active ? (frameValues[boundedIndex(frame, frameValues.length)] ?? "|") : " ";
  const value = active ? `${marker} ${label}` : label;
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? Text({ text: value }) : [Text({ text: value }), children],
      className: mergeUIClassName(
        rest.style?.recipe === undefined
          ? active
            ? UI_THEME_CLASS_NAMES["ui-loading"]
            : UI_THEME_CLASS_NAMES["ui-status"]
          : undefined,
        sourceClassName,
      ),
      label,
      style: mergeLayout(rest.style, {
        direction: "row",
        width: rest.style?.layout?.width ?? fraction(1),
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: {
        ...rest.semantics,
        role: "status",
        name: rest.semantics?.name ?? label,
        value: rest.semantics?.value ?? (active ? "loading" : "idle"),
        live: rest.semantics?.live ?? (active ? "polite" : "off"),
      },
    }),
  );
};

function boundedIndex(value: number, length: number): number {
  if (length <= 0) return 0;
  return Math.abs(Number.isSafeInteger(value) ? value : 0) % length;
}
