import { useState, type ReactElement } from "react";
import {
  Button,
  Cell,
  Checkbox,
  Column,
  Dialog,
  DialogTrigger,
  FieldError,
  Form,
  Heading,
  Input,
  Label,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  SearchField,
  Sheet,
  Row,
  Switch,
  Tab,
  TabList,
  TabPanel,
  Table,
  TableBody,
  TableHeader,
  Tabs,
  TextField,
  Toast,
  ToastContent,
  ToastQueue,
  ToastRegion,
  Text,
  Tree,
  TreeItem,
  TreeItemContent,
  type TableProps,
  type TreeItemRenderProps,
} from "sytui";
import { ROLE } from "./page.tsx";

const PRIMARY =
  "px-2 bg-primary text-primary-foreground data-[focus-visible]:underline data-[hovered]:bg-primary/80";
const QUIET =
  "px-2 bg-muted text-foreground data-[focus-visible]:underline data-[hovered]:bg-border";
const FIELD = "flex flex-col";
const INPUT = "flex-1 bg-muted px-1 data-[focus-visible]:underline";
const PROSE = "whitespace-normal text-muted-foreground";

interface Note {
  title: string;
  description: string;
}

function textField(props: {
  name: string;
  label: string;
  required?: boolean;
  defaultValue?: string;
  validate?: (value: string) => string | null;
}): ReactElement {
  return (
    <TextField
      name={props.name}
      isRequired={props.required ?? false}
      defaultValue={props.defaultValue ?? ""}
      {...(props.validate === undefined ? {} : { validate: props.validate })}
      className={FIELD}
    >
      <view className="flex flex-row gap-1">
        <Label className="w-[12ch] shrink-0">{props.label}</Label>
        <Input className={INPUT} />
      </view>
      <FieldError className="text-destructive" />
    </TextField>
  );
}

const email = (value: string): string | null =>
  /^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(value) ? null : "Enter an email address like ada@example.com";

const url = (value: string): string | null =>
  value === "" || /^https?:\/\/\S+$/u.test(value)
    ? null
    : "Start the address with http:// or https://";

/** A settings form: required and checked fields, a submit that validates, then a Toast. */
export function SettingsForm(): ReactElement {
  const [queue] = useState(() => new ToastQueue<Note>());
  const [news, setNews] = useState(true);
  const [digest, setDigest] = useState(false);
  const [saved, setSaved] = useState("Nothing saved yet");
  return (
    <view className="flex flex-col gap-1">
      <Form
        aria-label="Account settings"
        className="flex flex-col gap-1"
        onSubmit={(event) => {
          const summary = `${event.data.name ?? ""} <${event.data.email ?? ""}>`;
          setSaved(`Saved ${summary}`);
          queue.add({ title: "Settings saved", description: summary }, { timeout: 6000 });
        }}
        onReset={() => setSaved("Reset to the defaults")}
      >
        {textField({ name: "name", label: "Name", required: true, defaultValue: "Ada Lovelace" })}
        {textField({ name: "email", label: "Email", required: true, validate: email })}
        {textField({ name: "site", label: "Website", validate: url })}
        <Switch isSelected={news} onChange={setNews}>
          Product news
        </Switch>
        <Checkbox isSelected={digest} onChange={setDigest}>
          Weekly digest
        </Checkbox>
        <view className="flex flex-row gap-2">
          <Button type="submit" className={PRIMARY}>
            Save
          </Button>
          <Button type="reset" className={QUIET}>
            Reset
          </Button>
        </view>
      </Form>
      <text {...ROLE.status} className={PROSE}>
        {`${saved}. News ${news ? "on" : "off"}, digest ${digest ? "on" : "off"}.`}
      </text>
      <ToastRegion<Note> queue={queue}>
        {({ toast }) => (
          <Toast<Note> toast={toast}>
            <ToastContent>
              <Text slot="title">{toast.content.title}</Text>
              <Text slot="description">{toast.content.description}</Text>
            </ToastContent>
            <Button slot="close">x</Button>
          </Toast>
        )}
      </ToastRegion>
    </view>
  );
}

interface Person {
  id: string;
  name: string;
  role: string;
  team: string;
  status: string;
}

const PEOPLE: readonly Person[] = [
  { id: "ada", name: "Ada Lovelace", role: "Engineer", team: "Core", status: "Active" },
  { id: "grace", name: "Grace Hopper", role: "Admiral", team: "Compilers", status: "Active" },
  { id: "alan", name: "Alan Turing", role: "Researcher", team: "Core", status: "Away" },
  { id: "linus", name: "Linus Pauling", role: "Chemist", team: "Labs", status: "Active" },
  { id: "edsger", name: "Edsger Dijkstra", role: "Professor", team: "Labs", status: "Away" },
  { id: "barbara", name: "Barbara Liskov", role: "Engineer", team: "Compilers", status: "Active" },
  { id: "ken", name: "Ken Thompson", role: "Engineer", team: "Core", status: "Offline" },
  { id: "margaret", name: "Margaret Hamilton", role: "Lead", team: "Flight", status: "Active" },
];

type SortDescriptor = NonNullable<TableProps["sortDescriptor"]>;

const COLUMNS = ["name", "role", "team", "status"] as const;

/** A searchable, sortable, selectable table whose rows open a detail Sheet. */
export function PeopleTable(): ReactElement {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortDescriptor>({ column: "name", direction: "ascending" });
  const [selected, setSelected] = useState(0);
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState("ada");
  const needle = query.trim().toLowerCase();
  const column = COLUMNS.find((name) => name === sort.column) ?? "name";
  const rows = PEOPLE.filter((person) =>
    `${person.name} ${person.role} ${person.team}`.toLowerCase().includes(needle),
  ).toSorted(
    (a, b) => a[column].localeCompare(b[column]) * (sort.direction === "ascending" ? 1 : -1),
  );
  const active = PEOPLE.find((person) => person.id === activeId) ?? PEOPLE[0];
  return (
    <view className="flex flex-col gap-1">
      <SearchField
        aria-label="Search people"
        value={query}
        onChange={setQuery}
        className="flex flex-col"
      >
        <view className="flex flex-row gap-1">
          <Label>Search</Label>
          <Input placeholder="name, role or team" className={INPUT} />
        </view>
      </SearchField>
      <Table
        aria-label="People"
        selectionMode="multiple"
        sortDescriptor={sort}
        onSortChange={setSort}
        dependencies={[rows.map((person) => person.id).join(",")]}
        onSelectionChange={(keys) => setSelected(keys === "all" ? rows.length : keys.size)}
        onRowAction={(key) => {
          setActiveId(String(key));
          setOpen(true);
        }}
      >
        <TableHeader>
          <Column id="name" isRowHeader allowsSorting>
            Name
          </Column>
          <Column id="role" allowsSorting>
            Role
          </Column>
          <Column id="team" allowsSorting>
            Team
          </Column>
          <Column id="status" allowsSorting>
            Status
          </Column>
        </TableHeader>
        <TableBody>
          {rows.map((person) => (
            <Row key={person.id} id={person.id}>
              <Cell>{person.name}</Cell>
              <Cell>{person.role}</Cell>
              <Cell>{person.team}</Cell>
              <Cell>{person.status}</Cell>
            </Row>
          ))}
        </TableBody>
      </Table>
      <view className="flex flex-row gap-2 items-center">
        <text {...ROLE.status} className={PROSE}>
          {`${String(rows.length)} of ${String(PEOPLE.length)} shown, ${String(selected)} selected`}
        </text>
        <DialogTrigger isOpen={open} onOpenChange={setOpen}>
          <Button className={QUIET}>Details</Button>
          <Sheet side="right" isDismissable>
            <Dialog aria-label="Person details" className="flex flex-col gap-1 p-1">
              <Heading slot="title" level={2} className="font-bold text-ring">
                {active?.name ?? ""}
              </Heading>
              <text className="text-foreground">{`Role: ${active?.role ?? ""}`}</text>
              <text className="text-foreground">{`Team: ${active?.team ?? ""}`}</text>
              <text className="text-foreground">{`Status: ${active?.status ?? ""}`}</text>
              <Button slot="close" className={PRIMARY}>
                Close
              </Button>
            </Dialog>
          </Sheet>
        </DialogTrigger>
      </view>
    </view>
  );
}

const FILES: Readonly<Record<string, string>> = {
  "src/main.ts": 'import { run } from "sytui";\nimport { App } from "./app.tsx";\n\nrun(<App />);',
  "src/app.tsx": "export function App() {\n  return <text>Hello</text>;\n}",
  "docs/README.md": "# Project\n\nA SyTUI app.",
  "package.json": '{\n  "name": "demo",\n  "type": "module"\n}',
};

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

const row = (label: string) => (values: TreeItemRenderProps) => [
  values.hasChildItems ? (
    <Button key="chevron" slot="chevron" className="flex">
      {values.isExpanded ? "▾" : "▸"}
    </Button>
  ) : (
    <text key="chevron"> </text>
  ),
  <text key="label">{label}</text>,
];

function file(path: string): ReactElement {
  return (
    <TreeItem key={path} id={path} textValue={baseName(path)}>
      <TreeItemContent>{row(baseName(path))}</TreeItemContent>
    </TreeItem>
  );
}

function folder(id: string, children: readonly string[]): ReactElement {
  return (
    <TreeItem key={id} id={id} textValue={id}>
      <TreeItemContent>{row(id)}</TreeItemContent>
      {children.map(file)}
    </TreeItem>
  );
}

/** A file tree beside tabbed buffers, with a File menu and a status line. */
export function EditorLayout(): ReactElement {
  const [openFiles, setOpenFiles] = useState<readonly string[]>(["src/main.ts"]);
  const [active, setActive] = useState("src/main.ts");
  const [status, setStatus] = useState("Ready");
  const open = (path: string): void => {
    if (!(path in FILES)) return;
    setOpenFiles((current) => (current.includes(path) ? current : [...current, path]));
    setActive(path);
    setStatus(`Opened ${path}`);
  };
  const close = (path: string): void => {
    const rest = openFiles.filter((entry) => entry !== path);
    setOpenFiles(rest);
    if (active === path) setActive(rest.at(-1) ?? "");
    setStatus(`Closed ${path}`);
  };
  const menu = (key: string | number): void => {
    if (key === "save") setStatus(active === "" ? "Nothing to save" : `Saved ${active}`);
    else if (key === "close" && active !== "") close(active);
    else if (key === "close-all") {
      setOpenFiles([]);
      setActive("");
      setStatus("Closed every file");
    }
  };
  return (
    <view className="flex flex-col gap-1">
      <MenuTrigger>
        <Button className={`${QUIET} self-start`}>File</Button>
        <Popover>
          <Menu aria-label="File" onAction={menu}>
            <MenuItem id="save">Save</MenuItem>
            <MenuItem id="close">Close tab</MenuItem>
            <MenuItem id="close-all">Close all</MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>
      <view className="flex flex-col gap-1 2xl:flex 2xl:flex-row 2xl:gap-2">
        <Tree
          aria-label="Files"
          defaultExpandedKeys={["src"]}
          onAction={(key) => open(String(key))}
          className="flex flex-col 2xl:w-[24ch] 2xl:shrink-0"
        >
          {folder("src", ["src/main.ts", "src/app.tsx"])}
          {folder("docs", ["docs/README.md"])}
          {file("package.json")}
        </Tree>
        <view className="flex flex-col flex-1 min-w-0">
          {openFiles.length === 0 ? (
            <text className={PROSE}>Open a file from the tree.</text>
          ) : (
            <Tabs selectedKey={active} onSelectionChange={(key) => setActive(String(key))}>
              <TabList aria-label="Open files">
                {openFiles.map((path) => (
                  <Tab key={path} id={path}>
                    {baseName(path)}
                  </Tab>
                ))}
              </TabList>
              {openFiles.map((path) => (
                <TabPanel key={path} id={path}>
                  <view className="flex flex-col bg-muted px-2">
                    <text className="whitespace-pre text-foreground">{FILES[path] ?? ""}</text>
                  </view>
                </TabPanel>
              ))}
            </Tabs>
          )}
        </view>
      </view>
      <text {...ROLE.status} className={PROSE}>
        {status}
      </text>
    </view>
  );
}
