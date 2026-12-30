import {
  Breadcrumb,
  Breadcrumbs,
  Cell,
  Column,
  Disclosure,
  Icon,
  DisclosurePanel,
  Button,
  GridList,
  GridListItem,
  Link,
  ListBox,
  ListBoxItem,
  Menu,
  MenuItem,
  Row,
  Tab,
  Table,
  TableBody,
  TableHeader,
  TabList,
  TabPanel,
  Tabs,
  Tag,
  TagGroup,
  TagList,
  Toolbar,
  Separator,
  Tree,
  TreeItem,
  TreeItemContent,
  type ControlSize,
  type FieldSize,
} from "@synthryn/sytui";
import {
  axesOf,
  every,
  flagsOf,
  type AxisValue,
  type StateValue,
  marksOf,
  DISABLED,
  POINTED,
  PRESS_TO_OPEN,
  type StateProps,
} from "../shared/axes.ts";

type Mode = "none" | "single" | "multiple";

const modes: readonly AxisValue[] = every<Mode>()({
  none: "No selection",
  single: "Single",
  multiple: "Multiple",
});
const modeOf = (row: string): Mode => (row === "single" || row === "multiple" ? row : "none");

/** Hover, press and focus are held on the second item, which also is the disabled one. */
const itemStates: readonly StateValue[] = [...POINTED, { ...DISABLED, label: "Disabled item" }];

const textSizes = every<FieldSize>()({ small: "Small", default: "Default", large: "Large" });
const textSizeOf = (size: string): FieldSize =>
  size === "small" || size === "large" ? size : "default";

const off = (disabled: boolean | undefined): readonly string[] => (disabled === true ? ["b"] : []);
/** A collection's code with the two items of its specimen. */
const collection = (
  tag: string,
  mode: string,
  disabled: boolean | undefined,
  extra = "",
): string => {
  const [item, first, second] = ITEMS[tag] ?? ["Row", "Ada", "Lin"];
  const attributes = `${extra} selectionMode="${mode}"${disabled === true ? ' disabledKeys={["b"]}' : ""}`;
  return `<${tag} aria-label="${tag}"${attributes}>
  <${item} id="a">${first}</${item}>
  <${item} id="b">${second}</${item}>
</${tag}>`;
};
const ITEMS: Readonly<Record<string, readonly [string, string, string]>> = {
  ListBox: ["ListBoxItem", "Apple", "Banana"],
  GridList: ["GridListItem", "Apple", "Banana"],
  Menu: ["MenuItem", "Sidebar", "Status bar"],
  Tree: ["TreeItem", "README", "LICENSE"],
};

export const listBoxAxes = axesOf({
  rowName: "Selection",
  rows: modes,
  states: itemStates,
  cell: 24,
  draw: (row, _size, props) => (
    <ListBox
      aria-label="Fruit"
      selectionMode={modeOf(row)}
      defaultSelectedKeys={row === "none" ? [] : ["a"]}
      disabledKeys={off(props.isDisabled)}
    >
      <ListBoxItem id="a">Apple</ListBoxItem>
      <ListBoxItem id="b" {...marksOf(props)}>
        Banana
      </ListBoxItem>
    </ListBox>
  ),
  code: (row, _size, props) => collection("ListBox", row, props.isDisabled),
});

export const gridListAxes = axesOf({
  rowName: "Selection",
  rows: modes,
  states: itemStates,
  cell: 24,
  draw: (row, _size, props) => (
    <GridList
      aria-label="Fruit"
      selectionMode={modeOf(row)}
      defaultSelectedKeys={row === "none" ? [] : ["a"]}
      disabledKeys={off(props.isDisabled)}
    >
      <GridListItem id="a">Apple</GridListItem>
      <GridListItem id="b" {...marksOf(props)}>
        Banana
      </GridListItem>
    </GridList>
  ),
  code: (row, _size, props) => collection("GridList", row, props.isDisabled),
});

export const menuAxes = axesOf({
  omitted: PRESS_TO_OPEN,
  rowName: "Selection",
  rows: modes,
  states: itemStates,
  cell: 24,
  draw: (row, _size, props) => (
    <Menu
      aria-label="View"
      selectionMode={modeOf(row)}
      defaultSelectedKeys={row === "none" ? [] : ["a"]}
      disabledKeys={off(props.isDisabled)}
    >
      <MenuItem id="a">Sidebar</MenuItem>
      <MenuItem id="b" {...marksOf(props)}>
        Status bar
      </MenuItem>
    </Menu>
  ),
  code: (row, _size, props) => collection("Menu", row, props.isDisabled),
});

export const tableAxes = axesOf({
  rowName: "Selection",
  rows: modes,
  sizes: textSizes,
  states: itemStates,
  cell: 30,
  draw: (row, size, props) => (
    <Table
      aria-label="People"
      size={textSizeOf(size)}
      selectionMode={modeOf(row)}
      defaultSelectedKeys={row === "none" ? [] : ["a"]}
      disabledKeys={off(props.isDisabled)}
    >
      <TableHeader>
        <Column isRowHeader>Name</Column>
        <Column>Role</Column>
      </TableHeader>
      <TableBody>
        <Row id="a">
          <Cell>Ada</Cell>
          <Cell>Admin</Cell>
        </Row>
        <Row id="b" {...marksOf(props)}>
          <Cell>Lin</Cell>
          <Cell>Guest</Cell>
        </Row>
      </TableBody>
    </Table>
  ),
  code: (row, size, props) =>
    collection("Table", row, props.isDisabled, size === "default" ? "" : ` size="${size}"`),
});

const tagSizeOf = (size: string): ControlSize => textSizeOf(size);

export const tagGroupAxes = axesOf({
  rowName: "Selection",
  rows: modes,
  sizes: textSizes,
  omitted: { icon: { omit: "A tag holds text." } },
  states: itemStates,
  cell: 24,
  draw: (row, size, props) => (
    <TagGroup
      aria-label="Tags"
      size={tagSizeOf(size)}
      selectionMode={modeOf(row)}
      defaultSelectedKeys={row === "none" ? [] : ["a"]}
      disabledKeys={off(props.isDisabled)}
    >
      <TagList>
        <Tag id="a">Rust</Tag>
        <Tag id="b" {...marksOf(props)}>
          Zig
        </Tag>
      </TagList>
    </TagGroup>
  ),
  code: (
    row,
    size,
    props,
  ) => `<TagGroup aria-label="Tags"${size === "default" ? "" : ` size="${size}"`} selectionMode="${row}"${props.isDisabled === true ? ' disabledKeys={["b"]}' : ""}>
  <TagList>
    <Tag id="a">Rust</Tag>
    <Tag id="b">Zig</Tag>
  </TagList>
</TagGroup>`,
});

const treeItem = (id: string, label: string, marks: StateProps = {}): React.ReactElement => (
  <TreeItem id={id} textValue={label} {...marks}>
    <TreeItemContent>{label}</TreeItemContent>
  </TreeItem>
);

export const treeAxes = axesOf({
  rowName: "Selection",
  rows: modes,
  states: itemStates,
  cell: 24,
  draw: (row, _size, props) => (
    <Tree
      aria-label="Files"
      selectionMode={modeOf(row)}
      defaultSelectedKeys={row === "none" ? [] : ["a"]}
      defaultExpandedKeys={["src"]}
      disabledKeys={off(props.isDisabled)}
    >
      <TreeItem id="src" textValue="src">
        <TreeItemContent>src</TreeItemContent>
        {treeItem("a", "main.ts")}
        {treeItem("b", "keys.ts", marksOf(props))}
      </TreeItem>
      {treeItem("c", "README")}
    </Tree>
  ),
  code: (
    row,
    _size,
    props,
  ) => `<Tree aria-label="Files" selectionMode="${row}" defaultExpandedKeys={["src"]}${props.isDisabled === true ? ' disabledKeys={["b"]}' : ""}>
  <TreeItem id="src" textValue="src">
    <TreeItemContent>src</TreeItemContent>
    <TreeItem id="a" textValue="main.ts">
      <TreeItemContent>main.ts</TreeItemContent>
    </TreeItem>
    <TreeItem id="b" textValue="keys.ts">
      <TreeItemContent>keys.ts</TreeItemContent>
    </TreeItem>
  </TreeItem>
</Tree>`,
});

export const tabsAxes = axesOf({
  rowName: "Orientation",
  rows: every<"horizontal" | "vertical">()({ horizontal: "Horizontal", vertical: "Vertical" }),
  sizes: textSizes,
  states: [...POINTED, { ...DISABLED, label: "Disabled tab" }],
  cell: 30,
  draw: (row, size, props) => (
    <Tabs
      orientation={row === "vertical" ? "vertical" : "horizontal"}
      disabledKeys={off(props.isDisabled)}
    >
      <TabList aria-label="Output" size={textSizeOf(size)}>
        <Tab id="a">Log</Tab>
        <Tab id="b" {...marksOf(props)}>
          Diff
        </Tab>
      </TabList>
      <TabPanel id="a">Build</TabPanel>
      <TabPanel id="b">Patch</TabPanel>
    </Tabs>
  ),
  code: (
    row,
    size,
    props,
  ) => `<Tabs orientation="${row}"${props.isDisabled === true ? ' disabledKeys={["b"]}' : ""}>
  <TabList aria-label="Output"${size === "default" ? "" : ` size="${size}"`}>
    <Tab id="a">Log</Tab>
    <Tab id="b">Diff</Tab>
  </TabList>
  <TabPanel id="a">Build</TabPanel>
  <TabPanel id="b">Patch</TabPanel>
</Tabs>`,
});

export const breadcrumbsAxes = axesOf({
  states: [...POINTED, DISABLED],
  cell: 30,
  draw: (_row, _size, props) => (
    <Breadcrumbs aria-label="Location" {...(props.isDisabled === true ? { isDisabled: true } : {})}>
      <Breadcrumb id="home">
        <Link {...marksOf(props)}>Home</Link>
      </Breadcrumb>
      <Breadcrumb id="docs">
        <Link>Docs</Link>
      </Breadcrumb>
    </Breadcrumbs>
  ),
  code: (_row, _size, props) => `<Breadcrumbs aria-label="Location"${flagsOf(props)}>
  <Breadcrumb id="home">
    <Link>Home</Link>
  </Breadcrumb>
  <Breadcrumb id="docs">
    <Link>Docs</Link>
  </Breadcrumb>
</Breadcrumbs>`,
});

export const disclosureAxes = axesOf({
  rowName: "Value",
  rows: [
    { id: "closed", label: "Closed" },
    { id: "open", label: "Open" },
  ],
  states: [...POINTED, DISABLED],
  omitted: { isExpanded: { omit: "A row of the grid." } },
  cell: 24,
  draw: (row, _size, props) => (
    <Disclosure
      defaultExpanded={row === "open"}
      {...(props.isDisabled === true ? { isDisabled: true } : {})}
    >
      {({ isExpanded }) => (
        <>
          <Button slot="trigger" {...marksOf(props)}>
            <div className="flex flex-row gap-1">
              <Icon name={isExpanded ? "chevron-down" : "chevron-right"} />
              <span>Details</span>
            </div>
          </Button>
          <DisclosurePanel className="pl-[5ch]">Hidden until open.</DisclosurePanel>
        </>
      )}
    </Disclosure>
  ),
  code: (
    row,
    _size,
    props,
  ) => `<Disclosure${row === "open" ? " defaultExpanded" : ""}${flagsOf(props)}>
  <Button slot="trigger">Details</Button>
  <DisclosurePanel>Hidden until open.</DisclosurePanel>
</Disclosure>`,
});

const orientations = every<"horizontal" | "vertical">()({
  horizontal: "Horizontal",
  vertical: "Vertical",
});

export const toolbarAxes = axesOf({
  rowName: "Orientation",
  rows: orientations,
  sizes: textSizes,
  cell: 36,
  draw: (row, size) => (
    <Toolbar
      aria-label="Format"
      size={textSizeOf(size)}
      orientation={row === "vertical" ? "vertical" : "horizontal"}
    >
      <Button aria-label="Bold">B</Button>
      <Button aria-label="Italic">I</Button>
      <Separator orientation={row === "vertical" ? "horizontal" : "vertical"} />
      <Button aria-label="Underline">U</Button>
    </Toolbar>
  ),
  code: (
    row,
    size,
  ) => `<Toolbar aria-label="Format" orientation="${row}"${size === "default" ? "" : ` size="${size}"`}>
  <Button aria-label="Bold">B</Button>
  <Button aria-label="Italic">I</Button>
  <Separator />
  <Button aria-label="Underline">U</Button>
</Toolbar>`,
});

export const separatorAxes = axesOf({
  rowName: "Orientation",
  rows: orientations,
  cell: 20,
  draw: (row) =>
    row === "vertical" ? (
      <div className="flex flex-row gap-1 h-[3lh]">
        <span>Left</span>
        <Separator aria-label="Break" orientation="vertical" />
        <span>Right</span>
      </div>
    ) : (
      <div className="flex flex-col w-[16ch]">
        <span>Above</span>
        <Separator aria-label="Break" />
        <span>Below</span>
      </div>
    ),
  code: (row) => `<Separator orientation="${row}" />`,
});
