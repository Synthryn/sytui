import type { ReactElement } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { useInputElement, type InputProps } from "../text-field/input.ts";

/**
 * The props of `Input`: `value`, `defaultValue`, `onChange`, `placeholder`, `isDisabled`,
 * `isReadOnly`, `isInvalid`, `autoFocus`, `onSelectionChange`, the focus/key/hover handlers and the
 * render props. A `TextField` supplies them.
 */
export type TextAreaProps = InputProps;

/** Slot context of `TextArea`; `TextField` provides the same wiring as for `Input`, minus Enter-submits. */
export const TextAreaContext = createSlotContext<TextAreaProps, DirectHandle>();

/** `Input` plus room for several lines. */
export const TEXT_AREA_CLASS_NAME =
  "rounded-lg bg-background text-foreground px-2 ring-1 ring-border h-[5rem] data-[invalid]:ring-destructive data-[focused]:ring-2 data-[focused]:ring-ring data-[disabled]:text-muted-foreground";

/** A multi-line text input: Enter inserts a newline, Up and Down move the caret between lines. Compose it in a `TextField`. */
export function TextArea(props: TextAreaProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, TextAreaContext);
  return useInputElement(merged, ref, { multiline: true, defaultClassName: TEXT_AREA_CLASS_NAME });
}
