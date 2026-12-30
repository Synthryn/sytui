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
} from "@synthryn/sytui";
import {
  axesOf,
  every,
  flagsOf,
  type AxisValue,
  type StateValue,
  REST,
  PRESS_TO_OPEN,
} from "../shared/axes.ts";

type Mode = "none" | "single" | "multiple";

const modes: readonly AxisValue[] = every<Mode>()({
  none: "No selection",
  single: "Single",
  multiple: "Multiple",
});
const modeOf = (row: string): Mode => (row === "single" || row === "multiple" ? row : "none");

const disabledItem: readonly StateValue[] = [
  REST,
  { id: "isDisabled", label: "Disabled item", kind: "prop", props: { isDisabled: true } },
];

const off = (disabled: boolean | undefined): readonly string[] => (disabled === true ? ["b"] : []);
const collection = (tag: string, mode: string, disabled: boolean | undefined): string =>
  `<${tag} selectionMode="${mode}"${disabled === true ? ' disabledKeys={["b"]}' : ""}>…</${tag}>`;

export const listBoxAxes = axesOf({
  rowName: "Selection",
  rows: modes,
  states: disabledItem,
  cell: 24,
  draw: (row, _size, props) => (
    <ListBox
      aria-label="Fruit"
      selectionMode={modeOf(row)}
      defaultSelectedKeys={row === "none" ? [] : ["a"]}
      disabledKeys={off(props.isDisabled)}
    >
      <ListBoxItem id="a">Apple</ListBoxItem>
      <ListBoxItem id="b">Banana</ListBoxItem>
    </ListBox>
  ),
  code: (row, _size, props) => collection("ListBox", row, props.isDisabled),
});

export const gridListAxes = axesOf({
  rowName: "Selection",
  rows: modes,
  states: disabledItem,
  cell: 24,
  draw: (row, _size, props) => (
    <GridList
      aria-label="Fruit"
      selectionMode={modeOf(row)}
      defaultSelectedKeys={row === "none" ? [] : ["a"]}
      disabledKeys={off(props.isDisabled)}
    >
      <GridListItem id="a">Apple</GridListItem>
      <GridListItem id="b">Banana</GridListItem>
    </GridList>
  ),
  code: (row, _size, props) => collection("GridList", row, props.isDisabled),
});

export const menuAxes = axesOf({
  omitted: PRESS_TO_OPEN,
  rowName: "Selection",
  rows: modes,
  states: disabledItem,
  cell: 24,
  draw: (row, _size, props) => (
    <Menu
      aria-label="View"
      selectionMode={modeOf(row)}
      defaultSelectedKeys={row === "none" ? [] : ["a"]}
      disabledKeys={off(props.isDisabled)}
    >
      <MenuItem id="a">Sidebar</MenuItem>
      <MenuItem id="b">Status bar</MenuItem>
    </Menu>
  ),
  code: (row, _size, props) => collection("Menu", row, props.isDisabled),
});

export const tableAxes = axesOf({
  rowName: "Selection",
  rows: modes,
  states: disabledItem,
  cell: 30,
  draw: (row, _size, props) => (
    <Table
      aria-label="People"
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
        <Row id="b">
          <Cell>Lin</Cell>
          <Cell>Guest</Cell>
        </Row>
      </TableBody>
    </Table>
  ),
  code: (row, _size, props) => collection("Table", row, props.isDisabled),
});

export const tagGroupAxes = axesOf({
  rowName: "Selection",
  rows: modes,
  states: disabledItem,
  cell: 24,
  draw: (row, _size, props) => (
    <TagGroup
      aria-label="Tags"
      selectionMode={modeOf(row)}
      defaultSelectedKeys={row === "none" ? [] : ["a"]}
      disabledKeys={off(props.isDisabled)}
    >
      <TagList>
        <Tag id="a">Rust</Tag>
        <Tag id="b">Zig</Tag>
      </TagList>
    </TagGroup>
  ),
  code: (row, _size, props) => collection("TagGroup", row, props.isDisabled),
});

const treeItem = (id: string, label: string): React.ReactElement => (
  <TreeItem id={id} textValue={label}>
    <TreeItemContent>{label}</TreeItemContent>
  </TreeItem>
);

export const treeAxes = axesOf({
  rowName: "Selection",
  rows: modes,
  states: disabledItem,
  cell: 24,
  draw: (row, _size, props) => (
    <Tree
      aria-label="Files"
      selectionMode={modeOf(row)}
      defaultSelectedKeys={row === "none" ? [] : ["a"]}
      disabledKeys={off(props.isDisabled)}
    >
      {treeItem("a", "README")}
      {treeItem("b", "LICENSE")}
    </Tree>
  ),
  code: (row, _size, props) => collection("Tree", row, props.isDisabled),
});

export const tabsAxes = axesOf({
  rowName: "Orientation",
  rows: every<"horizontal" | "vertical">()({ horizontal: "Horizontal", vertical: "Vertical" }),
  states: disabledItem,
  cell: 30,
  draw: (row, _size, props) => (
    <Tabs
      orientation={row === "vertical" ? "vertical" : "horizontal"}
      disabledKeys={off(props.isDisabled)}
    >
      <TabList aria-label="Account">
        <Tab id="a">Profile</Tab>
        <Tab id="b">Billing</Tab>
      </TabList>
      <TabPanel id="a">Name</TabPanel>
      <TabPanel id="b">Plan</TabPanel>
    </Tabs>
  ),
  code: (row, _size, props) =>
    `<Tabs orientation="${row}"${props.isDisabled === true ? ' disabledKeys={["b"]}' : ""}>…</Tabs>`,
});

export const breadcrumbsAxes = axesOf({
  states: [
    REST,
    { id: "isDisabled", label: "Disabled", kind: "prop", props: { isDisabled: true } },
  ],
  cell: 30,
  draw: (_row, _size, props) => (
    <Breadcrumbs aria-label="Location" {...props}>
      <Breadcrumb id="home">
        <Link>Home</Link>
      </Breadcrumb>
      <Breadcrumb id="docs">
        <Link>Docs</Link>
      </Breadcrumb>
    </Breadcrumbs>
  ),
  code: (_row, _size, props) => `<Breadcrumbs${flagsOf(props)}>…</Breadcrumbs>`,
});

export const disclosureAxes = axesOf({
  rowName: "Value",
  rows: [
    { id: "closed", label: "Closed" },
    { id: "open", label: "Open" },
  ],
  states: [
    REST,
    { id: "isDisabled", label: "Disabled", kind: "prop", props: { isDisabled: true } },
  ],
  omitted: { isExpanded: { omit: "A row of the grid." } },
  cell: 24,
  draw: (row, _size, props) => (
    <Disclosure defaultExpanded={row === "open"} {...props}>
      {({ isExpanded }) => (
        <>
          <Button slot="trigger">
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
  code: (row, _size, props) =>
    `<Disclosure${row === "open" ? " defaultExpanded" : ""}${flagsOf(props)}>…</Disclosure>`,
});

const orientations = every<"horizontal" | "vertical">()({
  horizontal: "Horizontal",
  vertical: "Vertical",
});

export const toolbarAxes = axesOf({
  rowName: "Orientation",
  rows: orientations,
  cell: 24,
  draw: (row) => (
    <Toolbar aria-label="Format" orientation={row === "vertical" ? "vertical" : "horizontal"}>
      <Button>Bold</Button>
      <Button>Italic</Button>
    </Toolbar>
  ),
  code: (row) => `<Toolbar orientation="${row}">…</Toolbar>`,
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
