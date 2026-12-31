import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Dialog, DialogTrigger, Heading, Modal, ModalOverlay } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <DialogTrigger>
    <Button>Sign out</Button>
    <ModalOverlay isDismissable>
      <Modal>
        <Dialog>
          <Heading slot="title">Sign out of this device</Heading>
          <span>You will need your password to sign in again.</span>
          <div className="flex flex-row justify-end gap-[8px]">
            <Button slot="close">Stay signed in</Button>
            <Button slot="close" variant="destructive">
              Sign out
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  </DialogTrigger>
);
// #endregion

const doc: ComponentDoc = {
  name: "ModalOverlay",
  slug: "modal-overlay",
  group: "Layout",
  description:
    "The full-viewport layer of a modal: a backdrop and focus scope around a Modal. It sits above an inert page and returns focus to the invoker on close.",
  Demo,
  props: [
    {
      name: "initialFocus",
      type: "RefObject<DirectHandle | null>",
      description:
        "The element focused when it opens; a descendant with autoFocus wins, and without either the first focusable element.",
    },
    {
      name: "className",
      type: "string | function",
      description:
        "Classes added to the overlay root's defaults; a function replaces them. The defaults centre the Modal and size the root to the viewport.",
    },
    { name: "style", type: "CSSProperties | function", description: "Inline style of the root." },
    { name: "children", type: "ReactNode | function", description: "A Modal." },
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
    {
      name: "exitDuration",
      type: "number",
      default: "0",
      description:
        "Milliseconds it stays mounted after closing, with isExiting true, so an exit animation can play.",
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
      description: "It has closed and waits out its exitDuration.",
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
      "The default class name centres the Modal on both axes of the viewport with items-center and justify-center.",
      "Presses on the page below are dropped; a press anywhere outside the Modal closes it with isDismissable.",
    ],
  },
  source: `const Demo = () => (
  <DialogTrigger>
    <Button>Sign out</Button>
    <ModalOverlay isDismissable>
      <Modal>
        <Dialog>
          <Heading slot="title">Sign out of this device</Heading>
          <span>You will need your password to sign in again.</span>
          <div className="flex flex-row justify-end gap-[8px]">
            <Button slot="close">Stay signed in</Button>
            <Button slot="close" variant="destructive">
              Sign out
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  </DialogTrigger>
);`,
};

export default doc;
