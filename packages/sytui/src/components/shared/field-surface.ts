import { createContext } from "react";
import {
  ControlSizeContext,
  LEADING,
  fieldOutline,
  fieldPadding,
  type Control,
  type ControlSizeProp,
} from "./control.ts";

/** The size names every control takes; see `control.ts`. */
export type FieldSize = ControlSizeProp;

/** The size a `Group` or `Toolbar` gives the controls in it. */
export const FieldSizeContext = ControlSizeContext;

/** True below a `Group` that draws the surface of a field: the input inside it draws none. */
export const FieldGroupContext = createContext(false);

/**
 * The box of a field: as tall as a button of the same size, its content in the middle from top to
 * bottom. `focus` names the state that shows the focus outline.
 */
export const fieldBox = (control: Control, focus: Parameters<typeof fieldOutline>[1]): string =>
  `${LEADING} ${control.box} ${fieldPadding(control)} text-foreground ${fieldOutline(control, focus)}`;
