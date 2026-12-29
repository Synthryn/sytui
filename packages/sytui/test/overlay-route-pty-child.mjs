import process from "node:process";
import { createElement as h, useEffect, useState } from "react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CommandPalette,
  Dialog,
  DialogTrigger,
  Heading,
  Markdown,
  Modal,
  ModalOverlay,
  Popover,
  ProgressBar,
  Sheet,
  Text,
  Toast,
  ToastContent,
  ToastQueue,
  ToastRegion,
  Tooltip,
  TooltipTrigger,
  run,
  useEnvironment,
} from "@synthryn/sytui";

// A page that fills the screen, and over it one overlay after another: SIGUSR2 shows the next one.
// Each change of the drawn route and each shown overlay is written as an OSC marker.
const marker = (name) => process.stdout.write(`\u001b]9;sytui-overlay:${name}\u0007`);
const queue = new ToastQueue({ maxVisibleToasts: 1 });
const DOCUMENT = Array.from(
  { length: 12 },
  (_, index) => `## Part ${index}\n\nSome **bold** text with \`code\`.\n\n- one\n- two\n`,
).join("\n");
const SCENES = ["page", "modal", "popover", "toast", "sheet", "tooltip", "palette", "markdown"];

function Page() {
  return h(
    "view",
    { className: "flex flex-col gap-1" },
    h(Heading, null, "Overview"),
    ...Array.from({ length: 12 }, (_, index) =>
      h(
        Card,
        { key: index },
        h(
          CardContent,
          { className: "flex-row gap-2" },
          h(Badge, null, `item ${index}`),
          h(Button, null, `Open ${index}`),
          h(ProgressBar, { "aria-label": `Progress ${index}`, value: index * 8 }),
        ),
      ),
    ),
  );
}

function DialogOver({ popover = false }) {
  return h(
    ModalOverlay,
    { isOpen: true },
    h(
      Modal,
      null,
      h(
        Dialog,
        { "aria-label": "Help" },
        h(Heading, { slot: "title" }, "Help"),
        h(Text, null, "Dialog text"),
        h(
          DialogTrigger,
          { isOpen: popover },
          h(Button, null, "More"),
          h(Popover, null, h(Dialog, { "aria-label": "More" }, h(Text, null, "Popover text"))),
        ),
      ),
    ),
  );
}

const OVERLAYS = {
  page: () => null,
  modal: () => h(DialogOver),
  popover: () => h(DialogOver, { popover: true }),
  toast: () => h(DialogOver),
  sheet: () =>
    h(
      Sheet,
      { isOpen: true, side: "right" },
      h(Dialog, { "aria-label": "Sheet" }, h(Text, null, "Sheet text")),
    ),
  tooltip: () =>
    h(TooltipTrigger, { isOpen: true }, h(Button, null, "Hint"), h(Tooltip, null, "Tooltip text")),
  palette: () =>
    h(CommandPalette, {
      isOpen: true,
      sources: [
        {
          id: "commands",
          title: "Commands",
          items: [
            { id: "open", label: "Open file" },
            { id: "save", label: "Save file" },
          ],
        },
      ],
    }),
  markdown: () => h(DialogOver),
};

let advance;
function App() {
  const [index, setIndex] = useState(0);
  const scene = SCENES[index] ?? "page";
  const route = useEnvironment().graphics.renderer.value;
  advance = () => setIndex((current) => current + 1);
  useEffect(() => {
    if (scene === "toast") queue.add({ title: "Toast text" });
  }, [scene]);
  useEffect(() => {
    marker(`route:${route}`);
  }, [route]);
  return h(
    "view",
    { className: "flex flex-col size-full overflow-hidden" },
    // Monospaced text is the terminal's own on both routes, so it can be read in the output.
    h("text", { className: "font-mono cell:hidden" }, "PIXEL-CLASS"),
    h("text", { className: "font-mono pixel:hidden" }, "CELL-CLASS"),
    // First, so that the trigger of the tooltip is on the screen: the page is taller than that.
    OVERLAYS[scene](),
    scene === "markdown" ? h(Markdown, { source: DOCUMENT }) : h(Page),
    h(ToastRegion, { queue }, ({ toast }) =>
      h(Toast, { toast }, h(ToastContent, null, h(Text, { slot: "title" }, toast.content.title))),
    ),
  );
}

let shown = null;
const handle = run(h(App), {
  advanced: { externalOutputMode: "passthrough" },
  onCommitted: () => {
    if (shown !== null) return;
    shown = 0;
    marker(`pid:${process.pid}`);
  },
});
process.on("SIGUSR2", () => {
  advance();
  shown += 1;
  marker(`scene:${SCENES[shown]}`);
});
await handle.waitUntilExit();
