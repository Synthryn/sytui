import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Dialog, DialogTrigger, Heading, Modal } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <DialogTrigger>
    <Button>Invite</Button>
    <Modal isDismissable>
      <Dialog>
        <Heading slot="title">Invite teammate</Heading>
        <span>They get an email with a link to join.</span>
        <div className="flex flex-row justify-end gap-[8px]">
          <Button slot="close">Cancel</Button>
          <Button slot="close" variant="primary">
            Send invite
          </Button>
        </div>
      </Dialog>
    </Modal>
  </DialogTrigger>
);
// #endregion

const doc: ComponentDoc = {
  name: "Modal",
  slug: "modal",
  group: "Layout",
  description:
    "The surface of a modal: holds a Dialog, centred in the viewport above an inert page. Used alone it makes its own overlay.",
  Demo,
  props: [
    {
      name: "initialFocus",
      type: "RefObject<DirectHandle | null>",
      description:
        "The element focused when it opens; a descendant with autoFocus wins, and without either the first focusable element.",
    },
    {
      name: "exitDuration",
      type: "number",
      description:
        "Milliseconds it stays after closing, with isExiting true, so an exit animation can play. Default 0.",
    },
    {
      name: "className",
      type: "string | function",
      description: "Classes added to the surface's defaults; a function replaces them.",
    },
    {
      name: "style",
      type: "CSSProperties | function",
      description: "Inline style of the surface.",
    },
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
      description: "A press on the backdrop closes it. Escape closes it either way.",
    },
    {
      name: "isKeyboardDismissDisabled",
      type: "boolean",
      default: "false",
      description: "Escape no longer closes it.",
    },
    {
      name: "invokerId",
      type: "string",
      description:
        "The id of the element that opened it: focus returns there. A DialogTrigger provides it.",
    },
    { name: "slot", type: "string | null", description: "Slot name for ModalContext." },
  ],
  renderProps: [
    {
      name: "isEntering",
      type: "boolean",
      description: "Reserved for enter animations; always false.",
    },
    {
      name: "isExiting",
      type: "boolean",
      description: "Reserved for exit animations; always false.",
    },
  ],
  dataAttributes: [],
  keys: [
    { key: "Escape", action: "Closes the topmost modal." },
    { key: "Tab / Shift+Tab", action: "Moves focus inside the modal; the page below is inert." },
  ],
  a11y: {
    role: "none",
    name: "the Dialog inside",
    states: [],
    notes: [
      "The overlay is on the modal layer: the page below takes neither presses nor focus.",
      "Modal does not publish a role; the Dialog inside is the dialog.",
    ],
  },
  source: `const Demo = () => (
  <DialogTrigger>
    <Button>Invite</Button>
    <Modal isDismissable>
      <Dialog>
        <Heading slot="title">Invite teammate</Heading>
        <span>They get an email with a link to join.</span>
        <div className="flex flex-row justify-end gap-[8px]">
          <Button slot="close">Cancel</Button>
          <Button slot="close" variant="primary">
            Send invite
          </Button>
        </div>
      </Dialog>
    </Modal>
  </DialogTrigger>
);`,
};

export default doc;
