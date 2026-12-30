import {
  Icon,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  Sidebar,
  SidebarContent,
  SidebarInset,
  SidebarItem,
  SidebarProvider,
  SidebarTrigger,
  TokenField,
  TokenInput,
  type ButtonProps,
  type ControlSize,
  type FieldSize,
} from "@synthryn/sytui";
import type { ReactElement } from "react";
import {
  axesOf,
  every,
  propState,
  flagsOf,
  DISABLED,
  POINTED,
  REST,
  type StateProps,
  type StateValue,
} from "../shared/axes.ts";
import { handleHeld, useFieldHeld } from "../shared/held.ts";

const [, HOVER, , FOCUS] = POINTED;
const pointer: readonly StateValue[] = [
  ...(HOVER === undefined ? [] : [HOVER]),
  ...(FOCUS === undefined ? [] : [FOCUS]),
];

/** An item of a sidebar, with its label; a collapsed rail keeps the icon. */
const item = (label: string, icon: "folder" | "file", props: object): ReactElement => (
  <SidebarItem icon={<Icon name={icon} />} {...props}>
    {label}
  </SidebarItem>
);

export const sidebarAxes = axesOf({
  rowName: "Collapsible",
  rows: [
    { id: "open", label: "Open" },
    ...every<"offcanvas" | "icon" | "none">()({
      offcanvas: "Closed, off screen",
      icon: "Closed, icon rail",
      none: "Cannot close",
    }),
  ],
  states: [REST, { id: "right", label: "On the right", kind: "prop", props: { side: "right" } }],
  cell: 36,
  draw: (row, _size, props) => {
    const side = props.side === "right" ? "right" : "left";
    const sidebar = (
      <Sidebar
        aria-label={`${row} sidebar`}
        side={side}
        collapsible={row === "icon" || row === "none" ? row : "offcanvas"}
        className="w-[16ch]"
      >
        <SidebarContent>
          {item("Home", "folder", { "aria-current": "page" })}
          {item("Inbox", "file", {})}
        </SidebarContent>
      </Sidebar>
    );
    const inset = (
      <SidebarInset>
        <SidebarTrigger />
      </SidebarInset>
    );
    return (
      <SidebarProvider
        isExpanded={row === "open"}
        className="h-[6lh] w-[32ch] border border-border rounded-md overflow-hidden"
      >
        {side === "right" ? inset : sidebar}
        {side === "right" ? sidebar : inset}
      </SidebarProvider>
    );
  },
  code: (row, _size, props) => `<SidebarProvider${row === "open" ? "" : " defaultExpanded={false}"}>
  <Sidebar collapsible="${row === "open" ? "offcanvas" : row}"${props.side === "right" ? ' side="right"' : ""}>
    <SidebarContent>
      <SidebarItem icon={<Icon name="folder" />} aria-current="page">
        Home
      </SidebarItem>
    </SidebarContent>
  </Sidebar>
  <SidebarInset>
    <SidebarTrigger />
  </SidebarInset>
</SidebarProvider>`,
});

const itemSizes = every<ControlSize>()({
  small: "Small",
  default: "Default",
  large: "Large",
  icon: { omit: "A rail of icons sets it." },
});
const itemSizeOf = (size: string): ControlSize =>
  size === "default" || size === "large" ? size : "small";

export const sidebarItemAxes = axesOf({
  sizes: itemSizes,
  omitted: { icon: { omit: "A rail of icons sets it." } },
  states: [
    ...POINTED,
    { id: "isCurrent", label: "Current", kind: "prop", props: { "aria-current": "page" } },
    DISABLED,
  ],
  cell: 18,
  draw: (_row, size, props) => (
    <SidebarProvider>
      <Sidebar collapsible="none" aria-label="Items" className="w-[16ch] border-none">
        <SidebarItem icon={<Icon name="folder" />} size={itemSizeOf(size)} {...props}>
          Home
        </SidebarItem>
      </Sidebar>
    </SidebarProvider>
  ),
  code: (_row, size, props) =>
    `<SidebarItem icon={<Icon name="folder" />}${size === "default" ? ' size="default"' : size === "large" ? ' size="large"' : ""}${flagsOf(props)}>\n  Home\n</SidebarItem>`,
});

type Variant = NonNullable<ButtonProps["variant"]>;
const variantOf = (row: string): Variant =>
  row === "primary" || row === "secondary" || row === "destructive" ? row : "quiet";

export const sidebarTriggerAxes = axesOf({
  rows: every<Variant>()({
    quiet: "Quiet",
    primary: "Primary",
    secondary: "Secondary",
    destructive: "Destructive",
  }),
  sizes: every<ControlSize>()({
    small: "Small",
    default: "Default",
    large: "Large",
    icon: "Icon",
  }),
  states: [
    ...POINTED,
    DISABLED,
    { id: "isPending", label: "Pending", kind: "prop", props: { isPending: true } },
  ],
  cell: 12,
  draw: (row, size, props) => (
    <SidebarProvider className="w-[8ch]">
      <SidebarTrigger
        variant={variantOf(row)}
        size={size === "default" || size === "large" || size === "icon" ? size : "small"}
        {...props}
      />
    </SidebarProvider>
  ),
  code: (row, size, props) =>
    `<SidebarTrigger${row === "quiet" ? "" : ` variant="${row}"`}${size === "small" ? "" : ` size="${size}"`}${flagsOf(props)} />`,
});

const handleStates: readonly StateValue[] = [
  REST,
  ...(HOVER === undefined ? [] : [HOVER]),
  { id: "withHandle", label: "With grip", kind: "prop", props: { withHandle: true } },
  { ...DISABLED, label: "Handle disabled", playOnly: true },
];

export const resizableAxes = axesOf({
  rowName: "Orientation",
  rows: every<"horizontal" | "vertical">()({ horizontal: "Horizontal", vertical: "Vertical" }),
  states: handleStates,
  omitted: {
    isFocusVisible: { omit: "Lights the line as hover does, and puts a mark on the grip." },
    isPressed: { omit: "A press starts a drag." },
  },
  cell: 26,
  draw: (row, _size, props) => (
    <ResizablePanelGroup
      orientation={row === "vertical" ? "vertical" : "horizontal"}
      className="w-[22ch] h-[5lh] border border-border rounded-md"
    >
      <ResizablePanel className="px-1">One</ResizablePanel>
      <ResizableHandle {...props} className={handleHeld(props)} />
      <ResizablePanel className="px-1">Two</ResizablePanel>
    </ResizablePanelGroup>
  ),
  code: (row, _size, props) => `<ResizablePanelGroup orientation="${row}">
  <ResizablePanel>One</ResizablePanel>
  <ResizableHandle${flagsOf(props)} />
  <ResizablePanel>Two</ResizablePanel>
</ResizablePanelGroup>`,
});

const fieldSizes = every<FieldSize>()({ small: "Small", default: "Default", large: "Large" });
const fieldSizeOf = (size: string): FieldSize =>
  size === "small" || size === "large" ? size : "default";

function Tokens(props: { size: FieldSize; empty: boolean; state: StateProps }): ReactElement {
  const held = useFieldHeld(props.size !== "small", props.state);
  const { isDisabled, isInvalid, isReadOnly } = props.state;
  return (
    <TokenField
      aria-label="Topics"
      defaultValue={props.empty ? [] : ["rust"]}
      className="w-[26ch]"
      {...(isDisabled === true ? { isDisabled } : {})}
      {...(isInvalid === true ? { isInvalid } : {})}
      {...(isReadOnly === true ? { isReadOnly } : {})}
    >
      <TokenInput size={props.size} placeholder="Add" className={held} />
    </TokenField>
  );
}

const tokenStates: readonly StateValue[] = [
  REST,
  ...pointer,
  propState("isReadOnly", "Read-only"),
  propState("isInvalid", "Invalid"),
  DISABLED,
];

export const tokenFieldAxes = axesOf({
  rowName: "Value",
  rows: [
    { id: "filled", label: "Filled" },
    { id: "empty", label: "Empty" },
  ],
  sizes: fieldSizes,
  states: tokenStates,
  omitted: { isRequired: { omit: "Only the label shows it." } },
  cell: 29,
  draw: (row, size, props) => (
    <Tokens size={fieldSizeOf(size)} empty={row === "empty"} state={props} />
  ),
  code: (
    row,
    size,
    props,
  ) => `<TokenField${row === "empty" ? "" : ' defaultValue={["rust"]}'}${flagsOf(props)}>
  <TokenInput${size === "default" ? "" : ` size="${size}"`} placeholder="Add" />
</TokenField>`,
});
