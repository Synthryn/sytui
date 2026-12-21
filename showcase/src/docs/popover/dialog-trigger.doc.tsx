import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Dialog, DialogTrigger, Heading, Modal } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <DialogTrigger>
    <Button>Remove</Button>
    <Modal>
      <Dialog>
        <Heading slot="title">Delete file</Heading>
        <span>This cannot be undone.</span>
        <div className="flex flex-row justify-end gap-[8px]">
          <Button slot="close">Cancel</Button>
          <Button slot="close" variant="destructive">
            Delete
          </Button>
        </div>
      </Dialog>
    </Modal>
  </DialogTrigger>
);
// #endregion

const doc: ComponentDoc = {
  name: "DialogTrigger",
  slug: "dialog-trigger",
  group: "Layout",
  description:
    "Connects a trigger Button to the Popover or Modal beside it. It owns the open state and returns focus to the trigger on close.",
  Demo,
  props: [
    { name: "isOpen", type: "boolean", description: "Controlled open state." },
    { name: "defaultOpen", type: "boolean", description: "Initial open state." },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when it asks to open or close.",
    },
    { name: "children", type: "ReactNode", description: "A Button, then a Popover or Modal." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [
    { key: "Enter / Space", action: "Toggles the overlay." },
    { key: "Escape", action: "Closes an open popover from the trigger." },
  ],
  a11y: {
    role: "button",
    name: "the trigger's text",
    states: ["expanded"],
    notes: ["The trigger publishes aria-haspopup=dialog and expanded."],
  },
  source: `const Demo = () => (
  <DialogTrigger>
    <Button>Remove</Button>
    <Modal>
      <Dialog>
        <Heading slot="title">Delete file</Heading>
        <span>This cannot be undone.</span>
        <div className="flex flex-row justify-end gap-[8px]">
          <Button slot="close">Cancel</Button>
          <Button slot="close" variant="destructive">
            Delete
          </Button>
        </div>
      </Dialog>
    </Modal>
  </DialogTrigger>
);`,
};

export default doc;
