import type { ReactElement } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { fieldOutline, fieldPadding, useControl } from "../shared/control.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { continuingKeys, useInputElement, type InputProps } from "../text-field/input.ts";

export interface TextAreaProps extends InputProps {
  /**
   * Lines wrap before whole words, as on the web; a word wider than the box still breaks by cell.
   * `false` breaks every line at the edge of the box. Default `true`.
   */
  readonly wordWrap?: boolean;
}

/** `TextField` wires it like `Input`, minus Enter-submits. */
export const TextAreaContext = createSlotContext<TextAreaProps, DirectHandle>();

const TEXT_AREA_CLASS_NAME = "min-w-[12ch] h-24 rounded-md text-start text-foreground";

export function TextArea(props: TextAreaProps): ReactElement {
  const [merged, ref] = useContextProps(continuingKeys(props), TextAreaContext);
  const control = useControl(merged.size);
  return useInputElement(merged, ref, {
    multiline: true,
    wordWrap: merged.wordWrap !== false,
    defaultClassName: `${TEXT_AREA_CLASS_NAME} ${fieldPadding(control)} ${control.drawing === "cells" ? "" : "py-4 "}${fieldOutline(control, "focus")}`,
  });
}
