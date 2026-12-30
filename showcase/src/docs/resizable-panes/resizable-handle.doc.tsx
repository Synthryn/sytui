import type { ComponentDoc } from "../shared/doc.ts";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <ResizablePanelGroup className="h-[96px] border border-border rounded-lg">
    <ResizablePanel className="px-1">Locked</ResizablePanel>
    <ResizableHandle withHandle isDisabled />
    <ResizablePanel className="px-1">Editor</ResizablePanel>
  </ResizablePanelGroup>
);
// #endregion

const doc: ComponentDoc = {
  name: "ResizableHandle",
  slug: "resizable-handle",
  group: "Layout",
  description: "The line between two panels, which drags and moves with the arrow keys.",
  Demo,
  stage: "wide",
  props: [
    {
      name: "withHandle",
      type: "boolean",
      default: "false",
      description: "Draws a grip in the middle of the line.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Cannot be moved." },
    { name: "aria-label", type: "string", default: '"Resize panels"', description: "Its name." },
    {
      name: "className",
      type: "string | (values) => string",
      description: "A string adds to the look; a function replaces it.",
    },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is on it." },
    { name: "isDragging", type: "boolean", description: "It is being dragged." },
    { name: "isFocusVisible", type: "boolean", description: "Focused by keyboard." },
    { name: "isDisabled", type: "boolean", description: "Cannot be moved." },
  ],
  dataAttributes: [{ name: "data-focus-visible", description: "Focused by keyboard." }],
  keys: [{ key: "Arrow keys", action: "Move the handle." }],
  a11y: {
    role: "separator",
    name: "aria-label or aria-labelledby",
    states: ["aria-valuenow"],
    notes: [],
  },
  source: `const Demo = () => (
  <ResizablePanelGroup className="h-[96px] border border-border rounded-lg">
    <ResizablePanel className="px-1">Locked</ResizablePanel>
    <ResizableHandle withHandle isDisabled />
    <ResizablePanel className="px-1">Editor</ResizablePanel>
  </ResizablePanelGroup>
);`,
};

export default doc;
