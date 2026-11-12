import { createElement } from "react";
import type { Color } from "../shared/color.ts";
import type { ComponentDoc } from "../shared/doc.ts";
import { ColorField } from "../color-field/color-field.ts";
import { ColorSlider } from "../color-slider/color-slider.ts";
import { ColorSwatch } from "../color-swatch/color-swatch.ts";
import { ColorThumb } from "../color-thumb/color-thumb.ts";
import { Input } from "../text-field/input.ts";
import { Label } from "../label/label.ts";
import { SliderTrack } from "../slider/slider.ts";
import { ColorPicker } from "./color-picker.ts";

// #region demo
const Demo = () =>
  createElement(
    ColorPicker,
    { defaultValue: "hsl(210, 80%, 50%)" },
    createElement(
      "view",
      { className: "flex flex-col gap-1 w-full" },
      createElement(ColorSwatch),
      createElement(
        ColorSlider,
        { channel: "hue" },
        createElement(SliderTrack, null, createElement(ColorThumb)),
      ),
      createElement(ColorField, null, createElement(Label, null, "Hex"), createElement(Input)),
    ),
  );
// #endregion

export default {
  name: "ColorPicker",
  slug: "color-picker",
  group: "Color",
  description:
    "Shares one colour among the colour parts below it, so a swatch, slider, area, wheel, field or swatch picker shows it and changes it without wiring. It draws nothing itself.",
  Demo,
  variants: [
    {
      title: "Render function",
      Demo: () =>
        createElement(ColorPicker, {
          defaultValue: "#3b82f6",
          children: ({ color }: { color: Color }) =>
            createElement(
              "view",
              { className: "flex flex-col gap-1" },
              createElement(ColorSwatch),
              createElement("text", null, color.toString("hex")),
            ),
        }),
    },
  ],
  props: [
    {
      name: "value",
      type: "string | Color",
      description: "The picked colour; without it the picker keeps its own.",
    },
    {
      name: "defaultValue",
      type: "string | Color",
      default: "red",
      description: "The initial colour when uncontrolled.",
    },
    {
      name: "onChange",
      type: "(color: Color) => void",
      description: "Called with the new colour whenever any part changes it.",
    },
    {
      name: "children",
      type: "ReactNode | ({ color }) => ReactNode",
      description: "The parts, or a function of the picked colour that returns them.",
    },
  ],
  renderProps: [{ name: "color", type: "Color", description: "The picked colour." }],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "none",
    name: "None: the parts name themselves",
    states: [],
    notes: ["It renders no element; each part keeps its own role, name and keys."],
  },
  source: `const Demo = () =>
  createElement(
    ColorPicker,
    { defaultValue: "hsl(210, 80%, 50%)" },
    createElement(
      "view",
      { className: "flex flex-col gap-1 w-full" },
      createElement(ColorSwatch),
      createElement(
        ColorSlider,
        { channel: "hue" },
        createElement(SliderTrack, null, createElement(ColorThumb)),
      ),
      createElement(ColorField, null, createElement(Label, null, "Hex"), createElement(Input)),
    ),
  );`,
} satisfies ComponentDoc;
