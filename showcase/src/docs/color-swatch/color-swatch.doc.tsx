import type { ComponentDoc } from "../shared/doc.ts";
import { ColorSwatch } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <div className="flex flex-row gap-1">
    <ColorSwatch color="#e5484d" />
    <ColorSwatch color="hsl(142, 71%, 45%)" />
    <ColorSwatch color="rgb(59, 130, 246)" />
  </div>
);
// #endregion

// #region variant: Large
const LargeExample = () => <ColorSwatch color="#8b5cf6" className="w-[64px] h-[32px]" />;
// #endregion

// #region variant: Named
const NamedExample = () => <ColorSwatch color="#f59e0b" aria-label="Accent" />;
// #endregion

const doc: ComponentDoc = {
  name: "ColorSwatch",
  slug: "color-swatch",
  group: "Color",
  stage: "center",
  description:
    "A block filled with one colour, named for a screen reader by the colour's own name. It is two cells wide and one tall; a translucent colour is drawn over a checkerboard.",
  Demo,
  variants: [
    {
      title: "Large",
      Demo: LargeExample,
      source: `const LargeExample = () => <ColorSwatch color="#8b5cf6" className="w-[64px] h-[32px]" />;`,
    },
    {
      title: "Named",
      Demo: NamedExample,
      source: `const NamedExample = () => <ColorSwatch color="#f59e0b" aria-label="Accent" />;`,
    },
  ],
  props: [
    {
      name: "color",
      type: "string | Color",
      description:
        "The colour to show, as a string (`#rrggbb`, `hsl(...)`, `rgb(...)`) or a parsed Color; inside a ColorPicker it is the picked colour.",
    },
    {
      name: "locale",
      type: "string",
      default: "the I18nProvider locale",
      description: "The locale that names the colour.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "Prefixes the colour name in the accessible name.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of ColorSwatchContext to read.",
    },
    { name: "id", type: "string", description: "Element id." },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"w-[16px] h-[16px] flex items-center justify-center"',
      description: "A string adds to the default utilities; a function replaces them.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations; a background replaces the colour.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "Text drawn on the colour, in black or white whichever reads.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The swatch's host element." },
  ],
  renderProps: [
    { name: "color", type: "Color", description: "The colour shown." },
    {
      name: "colorName",
      type: "string",
      description: "The localized name, such as `vibrant red`.",
    },
  ],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "img",
    name: "The colour name, after an aria-label when there is one",
    states: [],
    notes: ['aria-roledescription is "color swatch".'],
  },
  source: `const Demo = () => (
  <div className="flex flex-row gap-1">
    <ColorSwatch color="#e5484d" />
    <ColorSwatch color="hsl(142, 71%, 45%)" />
    <ColorSwatch color="rgb(59, 130, 246)" />
  </div>
);`,
};

export default doc;
