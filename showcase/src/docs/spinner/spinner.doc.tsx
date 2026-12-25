import type { ComponentDoc } from "../shared/doc.ts";
import { Spinner } from "@synthryn/sytui";

// #region demo
const Demo = () => <Spinner aria-label="Loading" />;
// #endregion

// #region variant: Beside text
const BesideText = () => (
  <div className="flex flex-row gap-2">
    <Spinner aria-label="Saving" />
    <span>Saving</span>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "Spinner",
  slug: "spinner",
  group: "Status",
  description:
    "Shows that work of unknown length is running: a one-cell glyph that turns every 80 ms. It stands still under reduced motion.",
  Demo,
  variants: [
    {
      title: "Beside text",
      Demo: BesideText,
      source: `const BesideText = () => (
  <div className="flex flex-row gap-2">
    <Spinner aria-label="Saving" />
    <span>Saving</span>
  </div>
);`,
    },
  ],
  props: [
    {
      name: "aria-label",
      type: "string",
      default: '"Loading"',
      description: "Says what is running.",
    },
    { name: "className", type: "string", description: "Adds classes." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: { role: "progressbar", name: "aria-label", states: [], notes: ["It publishes no value."] },
  source: `const Demo = () => <Spinner aria-label="Loading" />;`,
};

export default doc;
