import type { QueuedToast } from "react-stately";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Icon, Text, Toast, ToastContent, ToastQueue, ToastRegion } from "@synthryn/sytui";

// #region demo
const queue = new ToastQueue<{ title: string }>({ maxVisibleToasts: 2 });
queue.add({ title: "Saved" });

const Item = ({ toast }: { toast: QueuedToast<{ title: string }> }) => (
  <Toast<{ title: string }> toast={toast}>
    <ToastContent>
      <Text slot="title">{toast.content.title}</Text>
    </ToastContent>
    <Button slot="close">
      <Icon name="close" />
    </Button>
  </Toast>
);

const Demo = () => (
  <div className="flex flex-row justify-center items-start w-full min-w-[48ch] h-[224px]">
    <Button onPress={() => void queue.add({ title: "Saved" })}>Save</Button>
    <ToastRegion<{ title: string }> queue={queue}>{Item}</ToastRegion>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "ToastRegion",
  slug: "toast-region",
  group: "Status",
  description:
    "The stack of a queue's visible toasts, on the system layer above any modal and pinned bottom-right. Pointer hover or keyboard focus inside holds the timeouts.",
  Demo,
  props: [
    {
      name: "placement",
      type: '"top start" | "top center" | "top end" | "bottom start" | "bottom center" | "bottom end"',
      default: '"bottom end"',
      description: "The corner or edge the messages gather at.",
    },
    { name: "id", type: "string", description: "Element id." },
    { name: "queue", type: "ToastQueue<Content>", description: "The queue the region shows." },
    {
      name: "children",
      type: "(props: { toast }) => ReactNode",
      description: "Renders one toast.",
    },
    {
      name: "aria-label",
      type: "string",
      default: '"Notifications"',
      description: "Names the region.",
    },
    {
      name: "className",
      type: "string | function",
      description: "Classes added to the defaults; a function replaces them.",
    },
    { name: "style", type: "CSSProperties | function", description: "Inline style." },
    { name: "slot", type: "string | null", description: "Slot name for ToastRegionContext." },
  ],
  renderProps: [
    { name: "visibleToasts", type: "QueuedToast[]", description: "The toasts on screen." },
  ],
  dataAttributes: [],
  keys: [
    {
      key: "Tab",
      action: "Reaches a toast's close button; keyboard focus inside holds the timeouts.",
    },
    {
      key: "F6",
      action:
        "Moves focus into the region; pressed inside it, returns focus to where it came from.",
    },
  ],
  a11y: {
    role: "region",
    name: "aria-label, default Notifications",
    states: [],
    notes: [
      "Render it directly in the application root: it is pinned to the corner of its container.",
      "It renders nothing while the queue is empty.",
    ],
  },
  source: `const queue = new ToastQueue<{ title: string }>({ maxVisibleToasts: 2 });
queue.add({ title: "Saved" });

const Item = ({ toast }: { toast: QueuedToast<{ title: string }> }) => (
  <Toast<{ title: string }> toast={toast}>
    <ToastContent>
      <Text slot="title">{toast.content.title}</Text>
    </ToastContent>
    <Button slot="close">
      <Icon name="close" />
    </Button>
  </Toast>
);

const Demo = () => (
  <div className="flex flex-row justify-center items-start w-full min-w-[48ch] h-[224px]">
    <Button onPress={() => void queue.add({ title: "Saved" })}>Save</Button>
    <ToastRegion<{ title: string }> queue={queue}>{Item}</ToastRegion>
  </div>
);`,
};

export default doc;
