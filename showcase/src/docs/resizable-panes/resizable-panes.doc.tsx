import type { ComponentDoc } from "../shared/doc.ts";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <ResizablePanelGroup className="h-[96px] border border-border rounded-lg">
    <ResizablePanel defaultSize={30} minSize={20} className="px-1">
      Files
    </ResizablePanel>
    <ResizableHandle withHandle />
    <ResizablePanel className="px-1">Editor</ResizablePanel>
  </ResizablePanelGroup>
);
// #endregion

// #region variant: Vertical
const VerticalExample = () => (
  <ResizablePanelGroup orientation="vertical" className="h-[144px] border border-border rounded-lg">
    <ResizablePanel className="px-1">Output</ResizablePanel>
    <ResizableHandle aria-label="Resize terminal" />
    <ResizablePanel defaultSize={40} className="px-1">
      Terminal
    </ResizablePanel>
  </ResizablePanelGroup>
);
// #endregion

const doc: ComponentDoc = {
  name: "ResizablePanelGroup",
  slug: "resizable-panel-group",
  group: "Layout",
  description:
    "Panels side by side or stacked, with a ResizableHandle between two of them. Drag the handle or move it with the arrow keys.",
  stage: "wide",
  Demo,
  variants: [
    {
      title: "Vertical",
      Demo: VerticalExample,
      source: `const VerticalExample = () => (
  <ResizablePanelGroup orientation="vertical" className="h-[144px] border border-border rounded-lg">
    <ResizablePanel className="px-1">Output</ResizablePanel>
    <ResizableHandle aria-label="Resize terminal" />
    <ResizablePanel defaultSize={40} className="px-1">
      Terminal
    </ResizablePanel>
  </ResizablePanelGroup>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      default: '"horizontal"',
      description: "How the panels are laid out.",
    },
    {
      name: "onLayout",
      type: "(sizes: number[]) => void",
      description: "The size of every panel in percent, after a resize by the user.",
    },
    {
      name: "keyboardResizeBy",
      type: "number",
      default: "10",
      description: "Percentage points one arrow key moves a handle.",
    },
    {
      name: "children",
      type: "ReactNode",
      description:
        "ResizablePanel (defaultSize, minSize, maxSize in percent) and ResizableHandle (withHandle, isDisabled, aria-label), as direct children.",
    },
    {
      name: "collapsible",
      type: "boolean",
      default: "false",
      description:
        "On a ResizablePanel: it folds away to 0 when a handle is dragged past half of its minSize, or by key.",
    },
    {
      name: "sizes",
      type: "readonly number[]",
      description:
        "Controlled sizes in percent, one per panel; a user's resize moves them once onLayout has set them here.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      description: "A string adds to the look; a function replaces it.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The group's host element." },
  ],
  renderProps: [
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      description: "The resolved orientation.",
    },
  ],
  dataAttributes: [
    { name: "data-orientation", description: "horizontal or vertical." },
    { name: "data-focus-visible", description: "On a handle focused by keyboard." },
  ],
  keys: [
    { key: "ArrowLeft / ArrowRight", action: "Move the handle of a horizontal group." },
    { key: "ArrowUp / ArrowDown", action: "Move the handle of a vertical group." },
    { key: "Enter", action: "Fold or unfold a collapsible panel beside the handle." },
    { key: "Home / End", action: "Give the panel before the handle its smallest or largest size." },
  ],
  a11y: {
    role: "separator",
    name: 'aria-label of the handle (default "Resize panels")',
    states: ["aria-valuenow", "aria-orientation"],
    notes: ["The value is the size in percent of the panel before the handle."],
  },
  source: `const Demo = () => (
  <ResizablePanelGroup className="h-[96px] border border-border rounded-lg">
    <ResizablePanel defaultSize={30} minSize={20} className="px-1">
      Files
    </ResizablePanel>
    <ResizableHandle withHandle />
    <ResizablePanel className="px-1">Editor</ResizablePanel>
  </ResizablePanelGroup>
);`,
};

export default doc;
