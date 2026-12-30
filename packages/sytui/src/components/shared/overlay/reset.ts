import { ButtonContext } from "../../button/button.ts";
import { GroupContext } from "../../group/group.ts";
import { LabelContext } from "../../label/label.ts";
import { InputContext } from "../../text-field/input.ts";
import { ControlSizeContext } from "../control.ts";
import { FieldGroupContext } from "../field-surface.ts";
import { FieldContext } from "../field.ts";
import { InToolbarContext } from "../roving-focus.ts";
import { provide, type ProvidedValue } from "../slots.ts";
import { FramedListContext } from "../spacing.ts";

/**
 * What an overlay takes away from its content: everything the opener's surroundings say about size,
 * grouping and fields, which belongs to the controls beside the trigger and not to the overlay.
 */
export function overlayReset(): readonly ProvidedValue[] {
  return [
    provide(ButtonContext, null),
    provide(ControlSizeContext, null),
    provide(FieldGroupContext, false),
    provide(FramedListContext, false),
    provide(GroupContext, null),
    provide(InToolbarContext, false),
    provide(InputContext, null),
    provide(LabelContext, null),
    provide(FieldContext, null),
  ];
}
