import type { ComponentDoc } from "../shared/doc.ts";
import { ColorSwatchPicker, ColorSwatchPickerItem } from "@synthryn/sytui";

const PALETTE = ["#e5484d", "#f5a524", "#30a46c", "#3b82f6", "#8e4ec6"];

// #region demo
const Demo = () => (
  <ColorSwatchPicker aria-label="Accent" defaultValue="#30a46c">
    <ColorSwatchPickerItem color="#e5484d" />
    <ColorSwatchPickerItem color="#f5a524" />
    <ColorSwatchPickerItem color="#30a46c" />
    <ColorSwatchPickerItem color="#3b82f6" />
    <ColorSwatchPickerItem color="#8e4ec6" />
  </ColorSwatchPicker>
);
// #endregion

// #region variant: Stack
const StackExample = () => (
  <div className="flex flex-row gap-[4ch]">
    {(["grid", "stack"] as const).map((layout) => (
      <div key={layout} className="flex flex-col gap-1 w-[16ch] overflow-hidden">
        <span>{layout}</span>
        <ColorSwatchPicker aria-label={`Accent ${layout}`} defaultValue="#30a46c" layout={layout}>
          {[...PALETTE, "#00a2c7", "#d6409f", "#978365"].map((color) => (
            <ColorSwatchPickerItem key={color} color={color} />
          ))}
        </ColorSwatchPicker>
      </div>
    ))}
  </div>
);
// #endregion

// #region variant: Disabled
const DisabledExample = () => (
  <ColorSwatchPicker aria-label="Accent" defaultValue="#30a46c" isDisabled>
    {PALETTE.map((color) => (
      <ColorSwatchPickerItem key={color} color={color} />
    ))}
  </ColorSwatchPicker>
);
// #endregion

const doc: ComponentDoc = {
  name: "ColorSwatchPicker",
  slug: "color-swatch-picker",
  group: "Color",
  stage: "center",
  description:
    "A single choice among colour swatches. One Tab stop; the arrow keys move focus between swatches, and Enter, Space or a click picks one.",
  Demo,
  given: {
    PALETTE: 'const PALETTE = ["#e5484d", "#f5a524", "#30a46c", "#3b82f6", "#8e4ec6"];',
  },
  variants: [
    {
      title: "Stack",
      Demo: StackExample,
      source: `const StackExample = () => (
  <div className="flex flex-row gap-[4ch]">
    {(["grid", "stack"] as const).map((layout) => (
      <div key={layout} className="flex flex-col gap-1 w-[16ch] overflow-hidden">
        <span>{layout}</span>
        <ColorSwatchPicker aria-label={\`Accent \${layout}\`} defaultValue="#30a46c" layout={layout}>
          {[...PALETTE, "#00a2c7", "#d6409f", "#978365"].map((color) => (
            <ColorSwatchPickerItem key={color} color={color} />
          ))}
        </ColorSwatchPicker>
      </div>
    ))}
  </div>
);`,
    },
    {
      title: "Disabled",
      Demo: DisabledExample,
      source: `const DisabledExample = () => (
  <ColorSwatchPicker aria-label="Accent" defaultValue="#30a46c" isDisabled>
    {PALETTE.map((color) => (
      <ColorSwatchPickerItem key={color} color={color} />
    ))}
  </ColorSwatchPicker>
);`,
    },
  ],
  props: [
    { name: "value", type: "string | Color", description: "The controlled colour." },
    {
      name: "defaultValue",
      type: "string | Color",
      description: "The initial colour when uncontrolled; without it nothing is picked.",
    },
    {
      name: "onChange",
      type: "(color: Color) => void",
      description: "Called with the colour of the swatch that was chosen.",
    },
    {
      name: "layout",
      type: '"grid" | "stack"',
      default: '"grid"',
      description: "A grid wraps the swatches onto rows; a stack keeps them on one row.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Disables every swatch.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "Names the list; give it one.",
    },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the list." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of ColorSwatchPickerContext to read.",
    },
    { name: "id", type: "string", description: "Element id." },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex flex-row flex-wrap"',
      description: "A string adds to the default utilities; a function replaces them.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "ColorSwatchPickerItems, each with the `color` it picks.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The list's host element." },
  ],
  renderProps: [
    { name: "layout", type: '"grid" | "stack"', description: "The layout in use." },
    { name: "isDisabled", type: "boolean", description: "The picker is disabled." },
  ],
  dataAttributes: [{ name: "data-disabled", description: "Present while disabled." }],
  keys: [
    { key: "Tab", action: "Moves to the picked swatch, or the last focused one." },
    { key: "ArrowRight / ArrowDown", action: "Focuses the next swatch, wrapping." },
    { key: "ArrowLeft / ArrowUp", action: "Focuses the previous swatch, wrapping." },
    { key: "ArrowLeft / ArrowRight", action: "Mirrored in right-to-left locales." },
    { key: "Home / End", action: "Focuses the first or last swatch." },
    { key: "Enter / Space", action: "Picks the focused swatch." },
  ],
  a11y: {
    role: "listbox",
    name: "aria-label or aria-labelledby",
    states: ["disabled", "selected"],
    notes: [
      "Each swatch is an option named by its colour, such as `vibrant red`, after its own aria-label when it has one.",
      "The picked swatch shows a dot and a keyboard-focused one a ring in the focus colour.",
    ],
  },
  source: `const Demo = () => (
  <ColorSwatchPicker aria-label="Accent" defaultValue="#30a46c">
    <ColorSwatchPickerItem color="#e5484d" />
    <ColorSwatchPickerItem color="#f5a524" />
    <ColorSwatchPickerItem color="#30a46c" />
    <ColorSwatchPickerItem color="#3b82f6" />
    <ColorSwatchPickerItem color="#8e4ec6" />
  </ColorSwatchPicker>
);`,
};

export default doc;
