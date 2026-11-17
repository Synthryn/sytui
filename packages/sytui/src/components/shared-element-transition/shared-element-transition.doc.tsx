import { useState, type ReactElement } from "react";
import { Button } from "../button/button.ts";
import type { ComponentDoc } from "../shared/doc.ts";
import { SharedElement } from "./shared-element.ts";
import { SharedElementTransition } from "./shared-element-transition.ts";

// #region demo
function Stack(): ReactElement {
  const [low, setLow] = useState(false);
  const dot = <SharedElement name="dot" duration={400} className="w-[16px] h-[16px] bg-primary" />;
  return (
    <SharedElementTransition>
      <div className="flex flex-col">
        <span className="text-muted-foreground">The square glides to the other row.</span>
        <Button onPress={() => setLow(!low)}>Swap</Button>
        <div className="h-[16px]">{low ? null : dot}</div>
        <div className="h-[16px]">{low ? dot : null}</div>
      </div>
    </SharedElementTransition>
  );
}
const Demo = () => <Stack />;
// #endregion

export default {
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
      <div className="flex flex-col">
        <span className="text-muted-foreground">The square glides to the other row.</span>
        <Button onPress={() => setLow(!low)}>Swap</Button>
        <div className="h-[16px]">{low ? null : dot}</div>
        <div className="h-[16px]">{low ? dot : null}</div>
      </div>
    </SharedElementTransition>
  );
}
const Demo = () => <Stack />;`,
} satisfies ComponentDoc;
