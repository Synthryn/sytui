import { Slider } from "../slider.ts";
import { Text } from "../controls.ts";
import { Grid } from "../grid.ts";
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

export function gridDefinitions(states: readonly string[]): readonly CatalogueDefinition[] {
  const sample = Text({ text: "Grid" });
  const props = [
    "children",
    "label",
    "columns",
    "rows",
    "columnTracks",
    "rowTracks",
    "gap",
    "rowGap",
    "columnGap",
    "viewportColumns",
    "viewportRows",
    "items",
    "partStyles",
  ];
  const sampleProps = {
    label: "grid",
    columns: [8, 8],
    rows: [1],
    viewportColumns: 20,
    children: ["Grid", "Grid"],
  };
  return [
    component(
      Grid,
      "Grid",
      "layout",
      props,
      states,
      { ...sampleProps, children: [sample, Text({ text: "Grid" })] },
      sampleProps,
      [],
      undefined,
      undefined,
      `<Grid label="grid" columns={[8, 8]} rows={[1]} viewportColumns={20}>
  <Text text="Grid" />
  <Text text="Grid" />
</Grid>`,
    ),
  ];
}
