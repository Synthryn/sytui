import type { ComponentDoc } from "../shared/doc.ts";
import {
  Icon,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarItem,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
} from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <SidebarProvider className="h-[192px]">
    <Sidebar>
      <SidebarHeader>Acme</SidebarHeader>
      <SidebarSeparator />
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Workspace</SidebarGroupLabel>
          <SidebarItem icon={<Icon name="folder" />} aria-current="page">
            Home
          </SidebarItem>
          <SidebarItem icon={<Icon name="file" />}>Inbox</SidebarItem>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarItem icon={<Icon name="settings" />}>Settings</SidebarItem>
      </SidebarFooter>
    </Sidebar>
    <SidebarInset>
      <div className="flex flex-row items-center gap-[1ch]">
        <SidebarTrigger />
        <span className="font-bold">Home</span>
      </div>
    </SidebarInset>
  </SidebarProvider>
);
// #endregion

// #region variant: Collapsed to icons
const IconRailExample = () => (
  <SidebarProvider defaultExpanded={false} className="h-[96px]">
    <Sidebar collapsible="icon">
      <SidebarContent>
        <SidebarItem icon={<Icon name="folder" />} aria-current="page">
          Home
        </SidebarItem>
        <SidebarItem icon={<Icon name="file" />}>Inbox</SidebarItem>
      </SidebarContent>
    </Sidebar>
    <SidebarInset>
      <div className="flex flex-row items-center gap-[1ch]">
        <SidebarTrigger />
        <span className="font-bold">Home</span>
      </div>
    </SidebarInset>
  </SidebarProvider>
);
// #endregion

// #region variant: Right side
const RightExample = () => (
  <SidebarProvider className="h-[96px]">
    <SidebarInset>
      <div className="flex flex-row items-center gap-[1ch]">
        <SidebarTrigger />
        <span className="font-bold">Home</span>
      </div>
    </SidebarInset>
    <Sidebar side="right" aria-label="Details">
      <SidebarContent>
        <SidebarItem>Properties</SidebarItem>
        <SidebarItem>History</SidebarItem>
      </SidebarContent>
    </Sidebar>
  </SidebarProvider>
);
// #endregion

const doc: ComponentDoc = {
  name: "Sidebar",
  slug: "sidebar",
  group: "Layout",
  description:
    "A column of navigation with a header, scrolling groups of items and a footer. SidebarProvider holds whether it is open and SidebarTrigger toggles it.",
  stage: "fill",
  Demo,
  variants: [
    {
      title: "Collapsed to icons",
      Demo: IconRailExample,
      source: `const IconRailExample = () => (
  <SidebarProvider defaultExpanded={false} className="h-[96px]">
    <Sidebar collapsible="icon">
      <SidebarContent>
        <SidebarItem icon={<Icon name="folder" />} aria-current="page">
          Home
        </SidebarItem>
        <SidebarItem icon={<Icon name="file" />}>Inbox</SidebarItem>
      </SidebarContent>
    </Sidebar>
    <SidebarInset>
      <div className="flex flex-row items-center gap-[1ch]">
        <SidebarTrigger />
        <span className="font-bold">Home</span>
      </div>
    </SidebarInset>
  </SidebarProvider>
);`,
    },
    {
      title: "Right side",
      Demo: RightExample,
      source: `const RightExample = () => (
  <SidebarProvider className="h-[96px]">
    <SidebarInset>
      <div className="flex flex-row items-center gap-[1ch]">
        <SidebarTrigger />
        <span className="font-bold">Home</span>
      </div>
    </SidebarInset>
    <Sidebar side="right" aria-label="Details">
      <SidebarContent>
        <SidebarItem>Properties</SidebarItem>
        <SidebarItem>History</SidebarItem>
      </SidebarContent>
    </Sidebar>
  </SidebarProvider>
);`,
    },
  ],
  props: [
    { name: "isExpanded", type: "boolean", description: "On SidebarProvider: whether it is open." },
    { name: "id", type: "string", description: "Element id." },
    {
      name: "side",
      type: '"left" | "right"',
      default: '"left"',
      description: "The edge it stands on.",
    },
    {
      name: "collapsible",
      type: '"offcanvas" | "icon" | "none"',
      default: '"offcanvas"',
      description: "What collapsing does: off the screen, a rail of icons, or nothing.",
    },
    { name: "aria-label", type: "string", default: '"Sidebar"', description: "Its name." },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "SidebarHeader, SidebarContent and SidebarFooter.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      description: "A string adds to the look; a function replaces it.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The sidebar's host element." },
  ],
  renderProps: [
    { name: "isExpanded", type: "boolean", description: "The sidebar is open." },
    { name: "state", type: '"expanded" | "collapsed"', description: "The same as a word." },
  ],
  dataAttributes: [
    { name: "data-state", description: "expanded or collapsed." },
    { name: "data-side", description: "left or right." },
    { name: "data-collapsible", description: "offcanvas or icon, while collapsed." },
    { name: "data-current", description: "On the item aria-current marks." },
  ],
  keys: [{ key: "Enter / Space", action: "Press the focused item or trigger." }],
  a11y: {
    role: "navigation",
    name: 'aria-label (default "Sidebar")',
    states: ["aria-current on an item", "aria-expanded on the trigger"],
    notes: ["On a rail of icons every item keeps its label as its name."],
  },
  source: `const Demo = () => (
  <SidebarProvider className="h-[192px]">
    <Sidebar>
      <SidebarHeader>Acme</SidebarHeader>
      <SidebarSeparator />
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Workspace</SidebarGroupLabel>
          <SidebarItem icon={<Icon name="folder" />} aria-current="page">
            Home
          </SidebarItem>
          <SidebarItem icon={<Icon name="file" />}>Inbox</SidebarItem>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarItem icon={<Icon name="settings" />}>Settings</SidebarItem>
      </SidebarFooter>
    </Sidebar>
    <SidebarInset>
      <div className="flex flex-row items-center gap-[1ch]">
        <SidebarTrigger />
        <span className="font-bold">Home</span>
      </div>
    </SidebarInset>
  </SidebarProvider>
);`,
};

export default doc;
