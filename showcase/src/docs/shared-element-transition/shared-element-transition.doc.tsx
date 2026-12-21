import { useState, type ReactElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button, SharedElement, SharedElementTransition } from "@synthryn/sytui";

// #region demo
function Stack(): ReactElement {
  const [low, setLow] = useState(false);
  const dot = <SharedElement name="dot" duration={400} className="w-[16px] h-[16px] bg-primary" />;
  return (
    <SharedElementTransition>
      <div className="flex flex-col items-center gap-2">
        <span className="text-muted-foreground">The square glides to the other row.</span>
        <Button onPress={() => setLow(!low)}>Swap</Button>
        <div className="flex flex-col gap-2 rounded-lg bg-muted px-3 py-2 w-[24ch]">
          <div className="h-[16px]">{low ? null : dot}</div>
          <div className="h-[16px]">{low ? dot : null}</div>
        </div>
      </div>
    </SharedElementTransition>
  );
}
const Demo = () => <Stack />;
// #endregion

const doc: ComponentDoc = {
  name: "SharedElementTransition",
  slug: "shared-element-transition",
  group: "Layout",
  description:
    "Scopes the SharedElements inside it: one that leaves while a same-named one arrives hands over its place. It renders no element of its own; Tabs, ToggleButtonGroup and RadioGroup use one for their SelectionIndicators.",
  Demo,
  variants: [],
  props: [
    {
      name: "children",
      type: "ReactNode",
      description: "The SharedElements to scope, anywhere below.",
    },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "none",
    name: "None",
    states: [],
    notes: ["Renders nothing itself: it adds no node to the accessibility tree."],
  },
  source: `function Stack(): ReactElement {
  const [low, setLow] = useState(false);
  const dot = <SharedElement name="dot" duration={400} className="w-[16px] h-[16px] bg-primary" />;
  return (
    <SharedElementTransition>
      <div className="flex flex-col items-center gap-2">
        <span className="text-muted-foreground">The square glides to the other row.</span>
        <Button onPress={() => setLow(!low)}>Swap</Button>
        <div className="flex flex-col gap-2 rounded-lg bg-muted px-3 py-2 w-[24ch]">
          <div className="h-[16px]">{low ? null : dot}</div>
          <div className="h-[16px]">{low ? dot : null}</div>
        </div>
      </div>
    </SharedElementTransition>
  );
}
const Demo = () => <Stack />;`,
};

export default doc;
