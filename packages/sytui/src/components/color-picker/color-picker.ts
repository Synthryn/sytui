import { createContext, createElement, type ReactNode } from "react";
import { useColorPickerState, type ColorPickerState } from "react-stately/useColorPickerState";
import { ColorAreaContext } from "../color-area/color-area.ts";
import { ColorFieldContext } from "../color-field/color-field.ts";
import { ColorSliderContext } from "../color-slider/color-slider.ts";
import { ColorSwatchPickerContext } from "../color-swatch-picker/color-swatch-picker.ts";
import { ColorSwatchContext } from "../color-swatch/color-swatch.ts";
import { ColorWheelContext } from "../color-wheel/color-wheel.ts";
import { DEFAULT_COLOR, type Color, type ColorValue } from "../shared/color.ts";
import { provide, Provider } from "../shared/slots.ts";

export interface ColorPickerProps {
  /** The picked colour; without it the picker keeps its own, starting at `defaultValue`. */
  value?: ColorValue;
  /** Default pure red. */
  defaultValue?: ColorValue;
  /** Called with the new colour whenever any part changes it. */
  onChange?: (color: Color) => void;
  /** The parts, or a function of the picked colour that returns them. */
  children?: ReactNode | ((values: { color: Color }) => ReactNode);
}

/** The state of the nearest `ColorPicker`: its `color` and `setColor`. */
export const ColorPickerStateContext = createContext<ColorPickerState | null>(null);

/**
 * Shares one colour among the colour parts below it: `ColorArea`, `ColorSlider`, `ColorWheel`,
 * `ColorField`, `ColorSwatch` and `ColorSwatchPicker` show it and change it, so any of them can
 * be dropped in without wiring. It draws nothing itself.
 */
export function ColorPicker(props: ColorPickerProps): ReactNode {
  const state = useColorPickerState({
    ...(props.value === undefined ? {} : { value: props.value }),
    defaultValue: props.defaultValue ?? DEFAULT_COLOR,
    ...(props.onChange === undefined ? {} : { onChange: props.onChange }),
  });
  const { color } = state;
  const setColor = (next: Color | null): void => {
    state.setColor(next);
  };
  const { children } = props;
  return createElement(Provider, {
    values: [
      provide(ColorPickerStateContext, state),
      provide(ColorAreaContext, { value: color, onChange: setColor }),
      provide(ColorSliderContext, { value: color, onChange: setColor }),
      provide(ColorWheelContext, { value: color, onChange: setColor }),
      provide(ColorFieldContext, { value: color, onChange: setColor }),
      provide(ColorSwatchPickerContext, { value: color, onChange: setColor }),
      provide(ColorSwatchContext, { color }),
    ],
    children: typeof children === "function" ? children({ color }) : children,
  });
}
