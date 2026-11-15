import { createElement } from "react";
import type { QueuedToast } from "react-stately";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Text } from "../text/text.ts";
import { Toast, ToastContent } from "./toast.ts";
import { ToastQueue, ToastRegion } from "./toast-region.ts";

// #region demo
const queue = new ToastQueue<{ title: string; body: string }>();
queue.add({ title: "Changes saved", body: "Your profile was updated." });

const Item = ({ toast }: { toast: QueuedToast<{ title: string; body: string }> }) =>
  createElement(
    Toast<{ title: string; body: string }>,
    { toast },
    createElement(
      ToastContent,
      null,
      createElement(Text, { slot: "title" }, toast.content.title),
      createElement(Text, { slot: "description" }, toast.content.body),
    ),
    createElement(Button, { slot: "close" }, "x"),
  );

const Demo = () =>
  createElement(
    "view",
    { className: "flex flex-row items-start w-full min-w-[48ch] h-[64px]" },
    createElement(
      Button,
      {
        onPress: () =>
          void queue.add({ title: "Changes saved", body: "Your profile was updated." }),
      },
      "Save",
    ),
    createElement(ToastRegion<{ title: string; body: string }>, { queue, children: Item }),
  );
// #endregion

export default {
  name: "Toast",
  slug: "toast",
  group: "Status",
  description:
    "One notification in a ToastRegion: an alert named by its title text. A close-slot Button inside dismisses it.",
  Demo,
  props: [
    { name: "id", type: "string", description: "Element id." },
    { name: "toast", type: "QueuedToast<Content>", description: "The queued toast to render." },
    { name: "aria-label", type: "string", description: "Names the toast instead of its title." },
    {
      name: "className",
      type: "string | function",
      description: "Classes; a string replaces the defaults.",
    },
    { name: "style", type: "CSSProperties | function", description: "Inline style." },
    {
      name: "children",
      type: "ReactNode | function",
      description: "ToastContent and a close button.",
    },
    { name: "slot", type: "string | null", description: "Slot name for ToastContext." },
  ],
  renderProps: [{ name: "toast", type: "QueuedToast", description: "The toast being rendered." }],
  dataAttributes: [],
  keys: [{ key: "Enter / Space", action: "Presses the focused close button." }],
  a11y: {
    role: "alert",
    name: 'Text slot="title"',
    states: [],
    notes: ['Described by Text slot="description"; published as a polite live region.'],
  },
  source: `const queue = new ToastQueue<{ title: string; body: string }>();
queue.add({ title: "Changes saved", body: "Your profile was updated." });

const Item = ({ toast }: { toast: QueuedToast<{ title: string; body: string }> }) =>
  createElement(
    Toast<{ title: string; body: string }>,
    { toast },
    createElement(
      ToastContent,
      null,
      createElement(Text, { slot: "title" }, toast.content.title),
      createElement(Text, { slot: "description" }, toast.content.body),
    ),
    createElement(Button, { slot: "close" }, "x"),
  );

const Demo = () =>
  createElement(
    "view",
    { className: "flex flex-row items-start w-full min-w-[48ch] h-[64px]" },
    createElement(
      Button,
      {
        onPress: () =>
          void queue.add({ title: "Changes saved", body: "Your profile was updated." }),
      },
      "Save",
    ),
    createElement(ToastRegion<{ title: string; body: string }>, { queue, children: Item }),
  );`,
} satisfies ComponentDoc;
