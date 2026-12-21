import type { ComponentDoc } from "../shared/doc.ts";
import {
  ColorField,
  ColorPicker,
  ColorSlider,
  ColorSwatch,
  ColorThumb,
  Input,
  Label,
  SliderTrack,
} from "@synthryn/sytui";
import type { Color } from "react-stately/Color";

// #region demo
const Demo = () => (
  <ColorPicker defaultValue="hsl(210, 80%, 50%)">
    <div className="flex flex-col gap-[16px] w-full">
      <span>Accent colour</span>
      <ColorSwatch className="w-[32px] h-[32px] rounded-md" />
      <ColorSlider channel="hue">
        <SliderTrack>
          <ColorThumb />
        </SliderTrack>
      </ColorSlider>
      <ColorField>
        <Label>Hex</Label>
        <Input />
      </ColorField>
    </div>
  </ColorPicker>
);
// #endregion

// #region variant: Render function
const RenderFunction = () => (
  <ColorPicker defaultValue="#3b82f6">
    {({ color }: { color: Color }) => (
      <div className="flex flex-col gap-[16px]">
        <ColorSwatch />
        <span>{color.toString("hex")}</span>
      </div>
    )}
  </ColorPicker>
);
// #endregion

const doc: ComponentDoc = {
  name: "ColorPicker",
  slug: "color-picker",
  group: "Color",
  description:
    "Shares one colour among the colour parts below it, so a swatch, slider, area, field or swatch picker shows it and changes it without wiring. It draws nothing itself.",
  Demo,
  variants: [
    {
      title: "Render function",
      Demo: RenderFunction,
      source: `const RenderFunction = () => (
  <ColorPicker defaultValue="#3b82f6">
    {({ color }: { color: Color }) => (
      <div className="flex flex-col gap-[16px]">
        <ColorSwatch />
        <span>{color.toString("hex")}</span>
      </div>
    )}
  </ColorPicker>
);`,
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
  source: `const Demo = () => (
  <ColorPicker defaultValue="hsl(210, 80%, 50%)">
    <div className="flex flex-col gap-[16px] w-full">
      <span>Accent colour</span>
      <ColorSwatch className="w-[32px] h-[32px] rounded-md" />
      <ColorSlider channel="hue">
        <SliderTrack>
          <ColorThumb />
        </SliderTrack>
      </ColorSlider>
      <ColorField>
        <Label>Hex</Label>
        <Input />
      </ColorField>
    </div>
  </ColorPicker>
);`,
};

export default doc;
