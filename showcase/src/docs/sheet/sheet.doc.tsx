import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Dialog, DialogTrigger, Heading, Sheet } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <DialogTrigger>
    <Button>Settings</Button>
    <Sheet side="right" isDismissable>
      <Dialog>
        <Heading slot="title">Display settings</Heading>
        <span>Choose a density and a color theme.</span>
        <div className="flex flex-row justify-end gap-[8px]">
          <Button slot="close">Cancel</Button>
          <Button slot="close" variant="primary">
            Save
          </Button>
        </div>
      </Dialog>
    </Sheet>
  </DialogTrigger>
);
// #endregion

const doc: ComponentDoc = {
  name: "Sheet",
  slug: "sheet",
  group: "Layout",
  description:
    "A modal panel docked to one edge of the viewport. It opens from a DialogTrigger and closes on Escape or a press beside it.",
  Demo,
  props: [
    {
      name: "side",
      type: '"left" | "right" | "top" | "bottom"',
      default: '"right"',
      description: "The edge the panel is docked to.",
    },
    {
      name: "initialFocus",
      type: "RefObject<DirectHandle | null>",
      description:
        "The element focused when it opens; a descendant with autoFocus wins, and without either the first focusable element.",
    },
    {
      name: "className",
      type: "string | function",
      description: "Classes of the panel; the edge-spanning size stays.",
    },
    { name: "style", type: "CSSProperties | function", description: "Inline style of the panel." },
    { name: "children", type: "ReactNode | function", description: "The dialog." },
    { name: "id", type: "string", description: "Element id." },
    { name: "isOpen", type: "boolean", description: "Controlled open state." },
    { name: "defaultOpen", type: "boolean", description: "Initial open state." },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when it asks to open or close.",
    },
    {
      name: "isDismissable",
      type: "boolean",
      default: "false",
      description: "A press beside the panel closes it.",
    },
    {
      name: "isKeyboardDismissDisabled",
      type: "boolean",
      default: "false",
      description: "Escape no longer closes it.",
    },
    { name: "invokerId", type: "string", description: "The id of the element that opened it." },
  ],
  renderProps: [
    { name: "side", type: "string", description: "The docked edge." },
    {
      name: "isEntering",
      type: "boolean",
      description: "The panel is still off its edge, about to slide in.",
    },
    {
      name: "isExiting",
      type: "boolean",
      description: "The sheet has closed and the panel is sliding back out through its edge.",
    },
  ],
  dataAttributes: [{ name: "data-side", description: "The docked edge." }],
  keys: [
    { key: "Escape", action: "Closes the topmost modal." },
    { key: "Tab / Shift+Tab", action: "Moves focus inside the modal; the page below is inert." },
  ],
  a11y: {
    role: "none",
    name: "the Dialog inside",
    states: [],
    notes: [
      "A Sheet is a modal: the page below is inert.",
      "The default panel is half the viewport deep. It slides in from its edge and back out on close, by whole cells on cell terminals.",
    ],
  },
  source: `const Demo = () => (
  <DialogTrigger>
    <Button>Settings</Button>
    <Sheet side="right" isDismissable>
      <Dialog>
        <Heading slot="title">Display settings</Heading>
        <span>Choose a density and a color theme.</span>
        <div className="flex flex-row justify-end gap-[8px]">
          <Button slot="close">Cancel</Button>
          <Button slot="close" variant="primary">
            Save
          </Button>
        </div>
      </Dialog>
    </Sheet>
  </DialogTrigger>
);`,
};

export default doc;
