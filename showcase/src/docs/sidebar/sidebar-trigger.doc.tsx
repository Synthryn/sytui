import type { ComponentDoc } from "../shared/doc.ts";
import { SidebarProvider, SidebarTrigger } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <SidebarProvider>
    <SidebarTrigger />
  </SidebarProvider>
);
// #endregion

const doc: ComponentDoc = {
  name: "SidebarTrigger",
  slug: "sidebar-trigger",
  group: "Layout",
  description: "A Button that opens and closes the sidebar of its SidebarProvider.",
  Demo,
  props: [
    {
      name: "variant",
      type: '"primary" | "secondary" | "destructive" | "quiet"',
      default: '"quiet"',
      description: "The Button's variants.",
    },
    {
      name: "size",
      type: '"small" | "default" | "large" | "icon"',
      default: '"small"',
      description: "The Button's sizes.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Takes no press." },
    { name: "isPending", type: "boolean", default: "false", description: "Shows a spinner." },
    { name: "onPress", type: "(event: PressEvent) => void", description: "Called on a press." },
    { name: "children", type: "ReactNode", description: "Instead of the menu icon." },
    {
      name: "type",
      type: '"button" | "submit" | "reset"',
      description: "submit submits and reset resets the enclosing Form on a press. Default button.",
    },
    {
      name: "look",
      type: "string | (control) => string",
      description:
        "The classes the button starts from instead of Button's own; className adds to them.",
    },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is on it." },
    { name: "isPressed", type: "boolean", description: "Held down." },
    { name: "isFocusVisible", type: "boolean", description: "Focused by keyboard." },
  ],
  dataAttributes: [],
  keys: [{ key: "Enter / Space", action: "Open or close the sidebar." }],
  a11y: {
    role: "button",
    name: '"Toggle Sidebar", or aria-label',
    states: ["aria-expanded", "aria-controls"],
    notes: [],
  },
  source: `const Demo = () => (
  <SidebarProvider>
    <SidebarTrigger />
  </SidebarProvider>
);`,
};

export default doc;
