import type { QueuedToast } from "react-stately";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Icon, Text, Toast, ToastContent, ToastQueue, ToastRegion } from "@synthryn/sytui";

// #region demo
const queue = new ToastQueue<{ title: string; body: string }>({ maxVisibleToasts: 2 });
queue.add({ title: "Changes saved", body: "Your profile was updated." });

const Item = ({ toast }: { toast: QueuedToast<{ title: string; body: string }> }) => (
  <Toast<{ title: string; body: string }> toast={toast}>
    <ToastContent>
      <Text slot="title">{toast.content.title}</Text>
      <Text slot="description">{toast.content.body}</Text>
    </ToastContent>
    <Button slot="close">
      <Icon name="close" />
    </Button>
  </Toast>
);

const Demo = () => (
  <div className="flex flex-row justify-center items-start w-full min-w-[48ch] h-[224px]">
    <Button
      onPress={() => void queue.add({ title: "Changes saved", body: "Your profile was updated." })}
    >
      Save
    </Button>
    <ToastRegion<{ title: string; body: string }> queue={queue}>{Item}</ToastRegion>
  </div>
);
// #endregion

const doc: ComponentDoc = {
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
      description: "Classes added to the defaults; a function replaces them.",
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
  source: `const queue = new ToastQueue<{ title: string; body: string }>({ maxVisibleToasts: 2 });
queue.add({ title: "Changes saved", body: "Your profile was updated." });

const Item = ({ toast }: { toast: QueuedToast<{ title: string; body: string }> }) => (
  <Toast<{ title: string; body: string }> toast={toast}>
    <ToastContent>
      <Text slot="title">{toast.content.title}</Text>
      <Text slot="description">{toast.content.body}</Text>
    </ToastContent>
    <Button slot="close">
      <Icon name="close" />
    </Button>
  </Toast>
);

const Demo = () => (
  <div className="flex flex-row justify-center items-start w-full min-w-[48ch] h-[224px]">
    <Button
      onPress={() => void queue.add({ title: "Changes saved", body: "Your profile was updated." })}
    >
      Save
    </Button>
    <ToastRegion<{ title: string; body: string }> queue={queue}>{Item}</ToastRegion>
  </div>
);`,
};

export default doc;
