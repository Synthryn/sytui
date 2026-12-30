import { useState } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button, ErrorBoundary } from "@synthryn/sytui";

// #region demo
const Preview = ({ broken }: { broken: boolean }) => {
  if (broken) throw new Error("The preview could not be drawn");
  return <span>The preview is drawn.</span>;
};

const Demo = () => {
  const [broken, setBroken] = useState(false);
  return (
    <div className="flex flex-col items-start gap-1 min-h-[5lh]">
      <Button variant="secondary" onPress={() => setBroken(!broken)}>
        {broken ? "Repair the preview" : "Break the preview"}
      </Button>
      <ErrorBoundary resetKeys={[broken]}>
        <Preview broken={broken} />
      </ErrorBoundary>
    </div>
  );
};
// #endregion

// #region variant: Custom fallback
const CustomExample = () => {
  const [broken, setBroken] = useState(true);
  return (
    <div className="flex flex-col items-start gap-1">
      <ErrorBoundary resetKeys={[broken]} fallback={<span>No preview for this file.</span>}>
        <Preview broken={broken} />
      </ErrorBoundary>
      <Button onPress={() => setBroken(!broken)}>Open another file</Button>
    </div>
  );
};
// #endregion

const doc: ComponentDoc = {
  name: "ErrorBoundary",
  slug: "error-boundary",
  group: "Status",
  description:
    "Keeps a render or effect error inside its subtree: the fallback is drawn there and the rest of the app stays.",
  Demo,
  variants: [
    {
      title: "Custom fallback",
      Demo: CustomExample,
      source: `const CustomExample = () => {
  const [broken, setBroken] = useState(true);
  return (
    <div className="flex flex-col items-start gap-1">
      <ErrorBoundary resetKeys={[broken]} fallback={<span>No preview for this file.</span>}>
        <Preview broken={broken} />
      </ErrorBoundary>
      <Button onPress={() => setBroken(!broken)}>Open another file</Button>
    </div>
  );
};`,
    },
  ],
  props: [
    { name: "children", type: "ReactNode", description: "The subtree it protects." },
    {
      name: "fallback",
      type: "ReactNode | ((error: unknown, retry: () => void) => ReactNode)",
      default: "the message and a retry button",
      description: "What is drawn in place of the failed subtree.",
    },
    {
      name: "onError",
      type: "(error: unknown, componentStack: string) => void",
      description: "Called once per failure, for a log or a report.",
    },
    {
      name: "resetKeys",
      type: "readonly unknown[]",
      description: "The children are tried again when one of these changes.",
    },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [{ key: "Enter / Space", action: "Presses the default fallback's retry button." }],
  a11y: {
    role: "alert",
    name: "the failure's own words",
    states: [],
    notes: [
      "Errors thrown by event handlers do not reach a boundary; they go to `onError` of `run`.",
    ],
  },
  source: `const Preview = ({ broken }: { broken: boolean }) => {
  if (broken) throw new Error("The preview could not be drawn");
  return <span>The preview is drawn.</span>;
};

const Demo = () => {
  const [broken, setBroken] = useState(false);
  return (
    <div className="flex flex-col items-start gap-1 min-h-[5lh]">
      <Button variant="secondary" onPress={() => setBroken(!broken)}>
        {broken ? "Repair the preview" : "Break the preview"}
      </Button>
      <ErrorBoundary resetKeys={[broken]}>
        <Preview broken={broken} />
      </ErrorBoundary>
    </div>
  );
};`,
};

export default doc;
