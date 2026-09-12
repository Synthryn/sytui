import { Slider } from "../slider.ts";
import { component } from "./registry-support.ts";
import type { CatalogueDefinition } from "./registry-types.ts";

const SLIDER_PROPS = [
  "value",
  "defaultValue",
  "min",
  "max",
  "step",
  "label",
  "disabled",
  "loading",
  "error",
  "noColor",
  "columns",
  "width",
  "showValue",
  "commandId",
  "decreaseCommandId",
  "increaseCommandId",
  "minCommandId",
  "maxCommandId",
  "setCommandId",
  "trackCommandId",
  "dragCommandId",
  "partStyles",
];

export function sliderDefinitions(states: readonly string[]): readonly CatalogueDefinition[] {
  return [
    component(Slider, "Slider", "forms", SLIDER_PROPS, states, {
      value: 50,
      columns: 80,
    }),
  ];
}
