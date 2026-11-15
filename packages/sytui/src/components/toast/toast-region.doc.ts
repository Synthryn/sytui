import { createElement } from "react";
import type { QueuedToast } from "react-stately";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Text } from "../text/text.ts";
import { Toast, ToastContent } from "./toast.ts";
import { ToastQueue, ToastRegion } from "./toast-region.ts";

// #region demo
const queue = new ToastQueue<{ title: string }>();
queue.add({ title: "Saved" });

const Item = ({ toast }: { toast: QueuedToast<{ title: string }> }) =>
  createElement(
    Toast<{ title: string }>,
    { toast },
    createElement(ToastContent, null, createElement(Text, { slot: "title" }, toast.content.title)),
    createElement(Button, { slot: "close" }, "x"),
  );

const Demo = () =>
  createElement(
    "view",
    { className: "flex flex-row items-start w-full min-w-[48ch] h-[64px]" },
    createElement(Button, { onPress: () => void queue.add({ title: "Saved" }) }, "Save"),
    createElement(ToastRegion<{ title: string }>, { queue, children: Item }),
  );
// #endregion

export default {
  name: "ToastRegion",
  slug: "toast-region",
  group: "Status",
  description:
    "The stack of a queue's visible toasts, on the system layer above any modal and pinned bottom-right. Pointer hover or keyboard focus inside holds the timeouts.",
  Demo,
  props: [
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
      description: "Classes; a string replaces the defaults.",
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
  source: `const queue = new ToastQueue<{ title: string }>();
queue.add({ title: "Saved" });

const Item = ({ toast }: { toast: QueuedToast<{ title: string }> }) =>
  createElement(
    Toast<{ title: string }>,
    { toast },
    createElement(ToastContent, null, createElement(Text, { slot: "title" }, toast.content.title)),
    createElement(Button, { slot: "close" }, "x"),
  );

const Demo = () =>
  createElement(
    "view",
    { className: "flex flex-row items-start w-full min-w-[48ch] h-[64px]" },
    createElement(Button, { onPress: () => void queue.add({ title: "Saved" }) }, "Save"),
    createElement(ToastRegion<{ title: string }>, { queue, children: Item }),
  );`,
} satisfies ComponentDoc;
