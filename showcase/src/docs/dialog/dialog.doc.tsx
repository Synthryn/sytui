import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Dialog, DialogTrigger, Heading, Modal } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <DialogTrigger>
    <div className="flex flex-row justify-center">
      <Button>Discard</Button>
    </div>
    <Modal>
      <Dialog>
        <Heading slot="title">Discard draft</Heading>
        <span>Unsaved changes will be lost.</span>
        <div className="flex flex-row justify-end gap-[8px]">
          <Button slot="close">Keep editing</Button>
          <Button slot="close" variant="destructive">
            Discard
          </Button>
        </div>
      </Dialog>
    </Modal>
  </DialogTrigger>
);
// #endregion

const doc: ComponentDoc = {
  name: "Dialog",
  slug: "dialog",
  group: "Layout",
  description:
    "The content of a modal or popover: a dialog named by its title heading. A close-slot Button inside closes the overlay.",
  Demo,
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "role",
      type: '"dialog" | "alertdialog"',
      default: '"dialog"',
      description: "alertdialog is for a dialog that needs an answer; it publishes as alertdialog.",
    },
    {
      name: "aria-label",
      type: "string",
      description: 'Names the dialog; without it a Heading slot="title" names it.',
    },
    { name: "aria-labelledby", type: "string", description: "Id of the naming element." },
    { name: "aria-describedby", type: "string", description: "Id of the describing element." },
    {
      name: "className",
      type: "string | function",
      description: "Classes; a string replaces the defaults.",
    },
    { name: "style", type: "CSSProperties | function", description: "Inline style." },
    {
      name: "children",
      type: "ReactNode | function",
      description: "Content, or a function of { close }.",
    },
    { name: "slot", type: "string | null", description: "Slot name for DialogContext." },
  ],
  renderProps: [
    { name: "close", type: "() => void", description: "Closes the overlay the dialog is in." },
  ],
  dataAttributes: [],
  keys: [{ key: "Escape", action: "Closes the overlay the dialog is in." }],
  a11y: {
    role: "dialog",
    name: 'aria-label, else the Heading slot="title"',
    states: [],
    notes: [
      "A dialog with nothing to tab to takes focus itself.",
      "In a Modal the dialog publishes modal; in a Popover it does not.",
      'Button slot="close" closes the overlay.',
    ],
  },
  source: `const Demo = () => (
  <DialogTrigger>
    <div className="flex flex-row justify-center">
      <Button>Discard</Button>
    </div>
    <Modal>
      <Dialog>
        <Heading slot="title">Discard draft</Heading>
        <span>Unsaved changes will be lost.</span>
        <div className="flex flex-row justify-end gap-[8px]">
          <Button slot="close">Keep editing</Button>
          <Button slot="close" variant="destructive">
            Discard
          </Button>
        </div>
      </Dialog>
    </Modal>
  </DialogTrigger>
);`,
};

export default doc;
