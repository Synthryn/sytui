import type { ReactElement } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { FIELD_SIZE_CLASS_NAMES, fieldSurface } from "../shared/field-surface.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { continuingKeys, useInputElement, type InputProps } from "../text-field/input.ts";

/**
 * The props of `Input`: `value`, `defaultValue`, `onChange`, `placeholder`, `isDisabled`,
 * `isReadOnly`, `isInvalid`, `autoFocus`, `onSelectionChange`, the focus/key/hover handlers and the
 * render props. A `TextField` supplies them. `wordWrap` wraps long lines before whole words
 * rather than at the cell where they overflow; a word wider than the box still breaks by cell.
 */
export interface TextAreaProps extends InputProps {
  readonly wordWrap?: boolean;
}

/** Slot context of `TextArea`; `TextField` provides the same wiring as for `Input`, minus Enter-submits. */
export const TextAreaContext = createSlotContext<TextAreaProps, DirectHandle>();

/** `Input` at its default size, with the padding of its text and room for four lines. */
const TEXT_AREA_CLASS_NAME = `min-w-[12ch] h-[6rem] ${fieldSurface("focused")} ${FIELD_SIZE_CLASS_NAMES.md}`;

/** A multi-line text input: Enter inserts a newline, Up and Down move the caret between lines. Compose it in a `TextField`. */
export function TextArea(props: TextAreaProps): ReactElement {
  const [merged, ref] = useContextProps(continuingKeys(props), TextAreaContext);
  return useInputElement(merged, ref, {
    multiline: true,
    wordWrap: merged.wordWrap === true,
    defaultClassName: TEXT_AREA_CLASS_NAME,
  });
}
