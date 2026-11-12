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

const INPUT =
  "rounded-lg bg-muted text-foreground px-2 ring-1 ring-border data-[focused]:ring-2 data-[focused]:ring-ring data-[invalid]:ring-destructive";
const PROSE = "whitespace-normal text-muted-foreground";

interface Note {
  title: string;
  description: string;
}

/** One titled card of the settings page. */
function Section(props: {
  title: string;
  description: string;
  children: ReactElement | readonly ReactElement[];
}): ReactElement {
  return (
    <view className="flex flex-col bg-background rounded-xl px-3 py-1">
      <Heading level={2} className="text-foreground font-bold">
        {props.title}
      </Heading>
      <text className={PROSE}>{props.description}</text>
      <view className="flex flex-col gap-1 mt-1">{props.children}</view>
    </view>
  );
}

function textField(props: {
  name: string;
  label: string;
  hint: string;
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
      className="flex flex-col flex-1 min-w-[24ch]"
    >
      <Label className="text-foreground font-bold">{props.label}</Label>
      <Input className={INPUT} />
      <Text slot="description" className={PROSE}>
        {props.hint}
      </Text>
      <FieldError className="text-destructive" />
    </TextField>
  );
}

/** Label on the left, control on the right: the whole row is the press target of the control. */
const SETTING =
  "flex flex-row-reverse justify-between gap-3 text-foreground data-[focus-visible]:underline";

/** A setting: its control row, then what it does. */
function settingRow(description: string, control: ReactElement): ReactElement {
  return (
    <view key={description} className="flex flex-col">
      {control}
      <text className={PROSE}>{description}</text>
    </view>
  );
}

const email = (value: string): string | null =>
  /^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(value) ? null : "Enter an email address like ada@example.com";

const url = (value: string): string | null =>
  value === "" || /^https?:\/\/\S+$/u.test(value)
    ? null
    : "Start the address with http:// or https://";

/** A settings page: cards of fields and switches, a submit that validates, then a Toast. */
export function SettingsForm(): ReactElement {
  const [queue] = useState(() => new ToastQueue<Note>());
  const [news, setNews] = useState(true);
  const [digest, setDigest] = useState(false);
  const [saved, setSaved] = useState("Nothing saved yet");
  return (
    <view className="flex flex-col gap-1 w-full max-w-[96ch]">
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
        <Section title="Profile" description="How you appear to the people you work with.">
          <view className="flex flex-row flex-wrap gap-x-3 gap-y-1">
            {textField({
              name: "name",
              label: "Name",
              hint: "Your full name.",
              required: true,
              defaultValue: "Ada Lovelace",
            })}
            {textField({
              name: "email",
              label: "Email",
              hint: "Used to sign in and for notifications.",
              required: true,
              validate: email,
            })}
          </view>
          {textField({
            name: "site",
            label: "Website",
            hint: "Shown on your profile. Optional.",
            validate: url,
          })}
        </Section>
        <Section title="Notifications" description="Choose what reaches your inbox.">
          {settingRow(
            "New features and improvements, about once a month.",
            <Switch className={SETTING} isSelected={news} onChange={setNews}>
              Product news
            </Switch>,
          )}
          {settingRow(
            "A summary of team activity every Monday.",
            <Checkbox className={SETTING} isSelected={digest} onChange={setDigest}>
              Weekly digest
            </Checkbox>,
          )}
        </Section>
        <view className="flex flex-row justify-end gap-2 px-3">
          <Button type="reset" variant="secondary">
            Reset
          </Button>
          <Button type="submit">Save</Button>
        </view>
      </Form>
      <text {...ROLE.status} className={`${PROSE} px-3`}>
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
          <Input placeholder="name, role or team" className={`flex-1 ${INPUT}`} />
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
          <Column id="name" isRowHeader allowsSorting width={20}>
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
          <Button variant="secondary">Details</Button>
          <Sheet side="right" isDismissable>
            <Dialog aria-label="Person details" className="flex flex-col gap-1 p-1">
              <Heading slot="title" level={2} className="font-bold text-ring">
                {active?.name ?? ""}
              </Heading>
              <text className="text-foreground">{`Role: ${active?.role ?? ""}`}</text>
              <text className="text-foreground">{`Team: ${active?.team ?? ""}`}</text>
              <text className="text-foreground">{`Status: ${active?.status ?? ""}`}</text>
              <Button slot="close">Close</Button>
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
        <Button variant="secondary">File</Button>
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
                  <view className="flex flex-col bg-background rounded-lg px-2">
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
