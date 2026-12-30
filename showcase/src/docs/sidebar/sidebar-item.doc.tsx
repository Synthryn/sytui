import type { ComponentDoc } from "../shared/doc.ts";
import { Icon, Sidebar, SidebarItem, SidebarProvider } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <SidebarProvider>
    <Sidebar collapsible="none" aria-label="Files">
      <SidebarItem icon={<Icon name="folder" />} aria-current="page">
        Sources
      </SidebarItem>
      <SidebarItem icon={<Icon name="file" />}>Notes</SidebarItem>
      <SidebarItem icon={<Icon name="file" />} isDisabled>
        Archive
      </SidebarItem>
    </Sidebar>
  </SidebarProvider>
);
// #endregion

const doc: ComponentDoc = {
  name: "SidebarItem",
  slug: "sidebar-item",
  group: "Layout",
  description:
    "A row of a sidebar that does something when pressed. aria-current marks where the user is.",
  Demo,
  props: [
    { name: "icon", type: "ReactNode", description: "Before the label; alone on a rail." },
    { name: "textValue", type: "string", description: "Its name when the children are not text." },
    { name: "aria-current", type: "string", description: "Marks the current location." },
    { name: "isDisabled", type: "boolean", default: "false", description: "Takes no press." },
    {
      name: "size",
      type: '"small" | "default" | "large" | "icon"',
      default: '"small"',
      description: "small is one row.",
    },
    { name: "onPress", type: "(event: PressEvent) => void", description: "Called on a press." },
    {
      name: "className",
      type: "string | (values) => string",
      description: "A string adds to the look; a function replaces it.",
    },
    { name: "children", type: "ReactNode | (values) => ReactNode", description: "The label." },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is on it." },
    { name: "isPressed", type: "boolean", description: "Held down." },
    { name: "isFocusVisible", type: "boolean", description: "Focused by keyboard." },
    { name: "isCurrent", type: "boolean", description: "aria-current marks it." },
    { name: "isIconOnly", type: "boolean", description: "The sidebar is a rail of icons." },
  ],
  dataAttributes: [{ name: "data-current", description: "On the item aria-current marks." }],
  keys: [{ key: "Enter / Space", action: "Press the item." }],
  a11y: {
    role: "button",
    name: "the label, textValue or aria-label",
    states: ["aria-current", "aria-disabled"],
    notes: [],
  },
  source: `const Demo = () => (
  <SidebarProvider>
    <Sidebar collapsible="none" aria-label="Files">
      <SidebarItem icon={<Icon name="folder" />} aria-current="page">
        Sources
      </SidebarItem>
      <SidebarItem icon={<Icon name="file" />}>Notes</SidebarItem>
      <SidebarItem icon={<Icon name="file" />} isDisabled>
        Archive
      </SidebarItem>
    </Sidebar>
  </SidebarProvider>
);`,
};

export default doc;
