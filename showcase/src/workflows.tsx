import { useState, type ReactElement } from "react";
import {
  Button,
  Cell,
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
  useRenderContext,
  type TreeItemRenderProps,
} from "sytui";
import { ROLE } from "./page.tsx";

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
    <div className="flex flex-col bg-background rounded-xl px-3 py-1">
      <Heading level={2} className="text-foreground font-bold">
        {props.title}
      </Heading>
      <span className={PROSE}>{props.description}</span>
      <div className="flex flex-col gap-1 mt-1">{props.children}</div>
    </div>
  );
}

function textField(props: {
  name: string;
  label: string;
  hint: string;
  required?: boolean;
  placeholder?: string;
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
      <Input
        className={({ defaultClassName }) => `${defaultClassName ?? ""} invalid:text-destructive`}
        {...(props.placeholder === undefined ? {} : { placeholder: props.placeholder })}
      />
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
    <div key={description} className="flex flex-col">
      {control}
      <span className={PROSE}>{description}</span>
    </div>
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
    <div className="flex flex-col gap-1 w-full max-w-[112ch]">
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
          <div className="flex flex-row flex-wrap gap-x-3 gap-y-1">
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
              placeholder: "ada@example.com",
              validate: email,
            })}
          </div>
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
            <Switch className={SETTING} isSelected={digest} onChange={setDigest}>
              Weekly digest
            </Switch>,
          )}
        </Section>
        <div className="flex flex-row justify-end gap-2 px-3">
          <Button type="reset" variant="secondary">
            Reset
          </Button>
          <Button type="submit">Save</Button>
        </div>
      </Form>
      <span {...ROLE.status} className={`${PROSE} px-3`}>
        {`${saved}. News ${news ? "on" : "off"}, digest ${digest ? "on" : "off"}.`}
      </span>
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
    </div>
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
const HEADINGS = { name: "Name", role: "Role", team: "Team", status: "Status" } as const;
/** The page width (columns) a column needs beyond the ones before it; narrower pages hide it, the details Sheet keeps every field. */
const COLUMN_FITS = { name: 0, status: 28, role: 40, team: 54 } as const;
/** The columns a terminal this wide leaves for the page: the sidebar (from 90 columns), padding and the checkbox. */
export const pageWidth = (columns: number): number => columns - (columns < 90 ? 0 : 28) - 14;

/** A header cell for `name`, or nothing on a page too narrow for it. */
const header = (name: (typeof COLUMNS)[number], width: number): ReactElement | null =>
  width < COLUMN_FITS[name] ? null : (
    <Column
      id={name}
      aria-label={HEADINGS[name]}
      isRowHeader={name === "name"}
      allowsSorting
      width={name === "name" ? 20 : "1fr"}
      className="font-bold"
    >
      {({ sortDirection }) =>
        `${HEADINGS[name]}${sortDirection === undefined ? "" : sortDirection === "ascending" ? " ▲" : " ▼"}`
      }
    </Column>
  );

const cell = (person: Person, name: (typeof COLUMNS)[number], width: number): ReactElement | null =>
  width < COLUMN_FITS[name] ? null : <Cell>{person[name]}</Cell>;

/** A searchable, sortable, selectable table whose rows open a detail Sheet. */
export function PeopleTable(): ReactElement {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortDescriptor>({ column: "name", direction: "ascending" });
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState("ada");
  const width = pageWidth(useRenderContext().viewport.columns);
  const needle = query.trim().toLowerCase();
  const column = COLUMNS.find((name) => name === sort.column) ?? "name";
  const rows = PEOPLE.filter((person) =>
    `${person.name} ${person.role} ${person.team}`.toLowerCase().includes(needle),
  ).toSorted(
    (a, b) => a[column].localeCompare(b[column]) * (sort.direction === "ascending" ? 1 : -1),
  );
  const active = PEOPLE.find((person) => person.id === activeId) ?? PEOPLE[0];
  return (
    <div className="flex flex-col gap-1">
      <SearchField
        aria-label="Search people"
        value={query}
        onChange={setQuery}
        className="flex flex-col"
      >
        <div className="flex flex-row gap-1">
          <Label>Search</Label>
          <Input size="sm" placeholder="name, role or team" style={{ flexGrow: 1 }} />
        </div>
      </SearchField>
      <Table
        aria-label="People"
        selectionMode="multiple"
        sortDescriptor={sort}
        onSortChange={setSort}
        dependencies={[rows.map((person) => person.id).join(","), String(width)]}
        onSelectionChange={(keys) =>
          setSelected(keys === "all" ? rows.map((person) => person.id) : [...keys].map(String))
        }
        onRowAction={(key) => {
          setActiveId(String(key));
          setOpen(true);
        }}
      >
        <TableHeader>
          {header("name", width)}
          {header("role", width)}
          {header("team", width)}
          {header("status", width)}
        </TableHeader>
        <TableBody>
          {rows.map((person) => (
            <Row key={person.id} id={person.id}>
              <Cell>{person.name}</Cell>
              {cell(person, "role", width)}
              {cell(person, "team", width)}
              {cell(person, "status", width)}
            </Row>
          ))}
        </TableBody>
      </Table>
      <div className="flex flex-row gap-2 items-center">
        <span {...ROLE.status} className={PROSE}>
          {`${String(rows.length)} of ${String(PEOPLE.length)} shown, ${String(selected.length)} selected`}
        </span>
        <Button
          variant="secondary"
          isDisabled={selected.length === 0}
          onPress={() => {
            setActiveId(selected[0] ?? activeId);
            setOpen(true);
          }}
        >
          Details
        </Button>
        <DialogTrigger isOpen={open} onOpenChange={setOpen}>
          <Sheet side="right" isDismissable>
            <Dialog aria-label="Person details" className="flex flex-col gap-1 p-1">
              <Heading slot="title" level={2} className="font-bold text-ring">
                {active?.name ?? ""}
              </Heading>
              <span className="text-foreground">{`Role: ${active?.role ?? ""}`}</span>
              <span className="text-foreground">{`Team: ${active?.team ?? ""}`}</span>
              <span className="text-foreground">{`Status: ${active?.status ?? ""}`}</span>
              <Button slot="close">Close</Button>
            </Dialog>
          </Sheet>
        </DialogTrigger>
      </div>
    </div>
  );
}

const FILES: Readonly<Record<string, string>> = {
  "src/main.ts": 'import { run } from "sytui";\nimport { App } from "./app.tsx";\n\nrun(<App />);',
  "src/app.tsx": "export function App() {\n  return <span>Hello</span>;\n}",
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
    <span key="chevron"> </span>
  ),
  <span key="label">{label}</span>,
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
  const wide = pageWidth(useRenderContext().viewport.columns) >= 56;
  return (
    <div className="flex flex-col gap-1">
      <MenuTrigger>
        <Button variant="secondary" className="self-start">
          File
        </Button>
        <Popover className="bg-background border border-ring rounded-lg">
          <Menu aria-label="File" onAction={menu} className="bg-background">
            <MenuItem id="save">Save</MenuItem>
            <MenuItem id="close">Close tab</MenuItem>
            <MenuItem id="close-all">Close all</MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>
      <div className={`flex ${wide ? "flex-row gap-2" : "flex-col gap-1"}`}>
        <Tree
          aria-label="Files"
          defaultExpandedKeys={["src"]}
          onAction={(key) => open(String(key))}
          className={`flex flex-col bg-background rounded-lg px-1 py-1 ${wide ? "w-[24ch] shrink-0" : ""}`}
        >
          {folder("src", ["src/main.ts", "src/app.tsx"])}
          {folder("docs", ["docs/README.md"])}
          {file("package.json")}
        </Tree>
        <div className="flex flex-col flex-1 min-w-0">
          {openFiles.length === 0 ? (
            <span className={PROSE}>Open a file from the tree.</span>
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
                  <div className="flex flex-col bg-background rounded-lg px-2 py-1 min-h-[8rem]">
                    <span className="whitespace-pre text-foreground">{FILES[path] ?? ""}</span>
                  </div>
                </TabPanel>
              ))}
            </Tabs>
          )}
        </div>
      </div>
      <span {...ROLE.status} className={PROSE}>
        {status}
      </span>
    </div>
  );
}
