import type { ReactElement } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { FIELD_SIZE_CLASS_NAMES, fieldSurface } from "../shared/field-surface.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { continuingKeys, useInputElement, type InputProps } from "../text-field/input.ts";

/** `wordWrap` wraps before whole words; a word wider than the box still breaks by cell. */
export interface TextAreaProps extends InputProps {
  readonly wordWrap?: boolean;
}

/** `TextField` wires it like `Input`, minus Enter-submits. */
export const TextAreaContext = createSlotContext<TextAreaProps, DirectHandle>();

const TEXT_AREA_CLASS_NAME = `min-w-[12ch] h-[6rem] ${fieldSurface("focused")} ${FIELD_SIZE_CLASS_NAMES.md}`;

export function TextArea(props: TextAreaProps): ReactElement {
  const [merged, ref] = useContextProps(continuingKeys(props), TextAreaContext);
  return useInputElement(merged, ref, {
    multiline: true,
    wordWrap: merged.wordWrap === true,
    defaultClassName: TEXT_AREA_CLASS_NAME,
  });
}
