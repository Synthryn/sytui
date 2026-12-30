import { useState, type ReactElement } from "react";
import {
  Button,
  Icon,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  SelectionIndicator,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Tree,
  TreeItem,
  TreeItemContent,
  useRenderContext,
  type DirectHandle,
  type DirectWheelEvent,
  type TreeItemRenderProps,
} from "@synthryn/sytui";
import { pageWidth, screenRows } from "./app-page.ts";
import { Hairline, useLook } from "./chrome.tsx";
import { highlightLine } from "./highlight.ts";
import { CODE_COLOR, ROLE } from "./page.tsx";

const FILES: Readonly<Record<string, string>> = {
  "src/main.ts": [
    "// Start the app on the terminal and wait for it to exit; a line this long scrolls sideways instead of being cut off at the pane edge.",
    'import { run } from "@synthryn/sytui";',
    'import { App } from "./app.tsx";',
    "",
    "const handle = run(<App />);",
    "await handle.waitUntilExit();",
  ].join("\n"),
  "src/app.tsx": [
    'import { useState } from "react";',
    'import { Button } from "@synthryn/sytui";',
    "",
    "export function App() {",
    "  const [count, setCount] = useState(0);",
    "  return (",
    '    <div className="flex flex-col gap-1 p-1">',
    "      <span>{`Pressed ${count} times`}</span>",
    "      <Button onPress={() => setCount(count + 1)}>Press</Button>",
    "    </div>",
    "  );",
    "}",
  ].join("\n"),
  "docs/README.md": "# Project\n\nA SyTUI app.\n\nRun it with `npm start`.",
  "package.json": [
    "{",
    '  "name": "demo",',
    '  "type": "module",',
    '  "scripts": { "start": "node src/main.ts" }',
    "}",
  ].join("\n"),
};

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

const row = (label: string) => (values: TreeItemRenderProps) => [
  values.hasChildItems ? (
    <Button key="chevron" slot="chevron" className="flex w-[4ch] justify-center">
      <Icon name={values.isExpanded ? "chevron-down" : "chevron-right"} />
    </Button>
  ) : (
    <span key="chevron" className="w-[4ch]" />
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

/** The key step of the code pane, in columns. */
const KEY_STEP = 4;

interface PaneKey {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
}

/** Where the code stands sideways: its offset, its longest line and the columns that show. */
interface Across {
  readonly left: number;
  readonly total: number;
  readonly room: number;
}

/** A layout or scroll report of the code column. */
interface CodeReport {
  readonly scrollOffset: { readonly column: number };
  readonly scrollExtent: { readonly width: number };
  readonly contentRect: { readonly width: number };
}

function HorizontalBar(props: Across & { readonly code: DirectHandle | null }): ReactElement {
  const { room, total, left, code } = props;
  const hidden = total - room;
  const size = Math.max(1, Math.round((room * room) / total));
  const start = Math.round(((room - size) * left) / hidden);
  return (
    <span
      className="font-mono whitespace-pre text-muted-foreground"
      aria-hidden
      {...{
        onPointerDown: (event: { readonly button: string; readonly localColumn: number }) => {
          if (event.button === "primary") {
            code?.scrollTo({ column: Math.round((event.localColumn / room) * hidden) });
          }
        },
        // A vertical wheel finds nothing to scroll up or down in the code and goes to the page.
        onWheel: (event: DirectWheelEvent) => {
          if (code !== null) event.scroll(code);
        },
      }}
    >
      {`${"─".repeat(start)}${"━".repeat(size)}${"─".repeat(room - size - start)}`}
    </span>
  );
}

/** Lines never wrap; the code scrolls sideways beside its line numbers instead. */
function CodePane(props: { source: string }): ReactElement {
  const lines = props.source.split("\n");
  const gutter = String(lines.length).length;
  const [code, setCode] = useState<DirectHandle | null>(null);
  const [across, setAcross] = useState<Across>({ left: 0, total: 0, room: 0 });
  const { left, total, room } = across;
  const track = ({ scrollOffset, scrollExtent, contentRect }: CodeReport): void => {
    const next = { left: scrollOffset.column, total: scrollExtent.width, room: contentRect.width };
    if (next.left !== left || next.total !== total || next.room !== room) setAcross(next);
  };
  const onKeyDown = (event: PaneKey): void => {
    const column =
      event.key === "ArrowLeft"
        ? left - KEY_STEP
        : event.key === "ArrowRight"
          ? left + KEY_STEP
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? total - room
              : null;
    if (column === null || event.modifiers.length > 0) return;
    event.preventDefault();
    code?.scrollTo({ column: Math.max(0, column) });
  };
  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div
        {...ROLE.region}
        aria-label="Code"
        className="flex flex-col flex-1 min-h-0 overflow-y-auto px-1 py-1"
        tabIndex={0}
        {...{ onKeyDown }}
      >
        <div className="flex flex-row gap-2 shrink-0">
          <div className="flex flex-col shrink-0">
            {lines.map((_, index) => (
              <span key={index} className="font-mono whitespace-pre text-muted-foreground">
                {String(index + 1).padStart(gutter)}
              </span>
            ))}
          </div>
          <div
            className="flex flex-col flex-1 min-w-0 items-start overflow-x-auto"
            {...{ ref: setCode, onLayoutChange: track, onScroll: track }}
          >
            {lines.map((line, index) => (
              <div key={index} className="flex flex-row h-4 shrink-0">
                {highlightLine(line).map((token, at) => (
                  <span key={at} className={`font-mono whitespace-pre ${CODE_COLOR[token.kind]}`}>
                    {token.text}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
      {total > room ? (
        <div className="flex flex-row px-1">
          <span className="font-mono whitespace-pre">{" ".repeat(gutter + 2)}</span>
          <HorizontalBar {...across} code={code} />
        </div>
      ) : null}
    </div>
  );
}

/** The title bar: the File menu, with the title in the middle of the window. */
function TitleBar(props: { menu: (key: string | number) => void }): ReactElement {
  return (
    // The window's border takes the row above, so with pixels half a row up is the middle.
    <div className="relative flex flex-row shrink-0 px-1 bg-card pixel:*:-translate-y-[0.5lh]">
      <span className="absolute inset-x-0 text-center text-muted-foreground">demo — SyTUI</span>
      <MenuTrigger>
        <Button size="small" variant="quiet">
          File
        </Button>
        <Popover className="bg-card border border-ring rounded-lg">
          <Menu aria-label="File" onAction={props.menu} className="bg-card">
            <MenuItem id="save">Save</MenuItem>
            <MenuItem id="close">Close tab</MenuItem>
            <MenuItem id="close-all">Close all</MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>
    </div>
  );
}

/** The open files. With pixels the strip is two rows, so a name stands in its middle. */
function FileTabs(props: {
  files: readonly string[];
  active: string;
  close: (path: string) => void;
}): ReactElement {
  const { pixels } = useLook();
  const tone = pixels
    ? "data-[selected]:bg-background data-[selected]:text-foreground"
    : "data-[selected]:bg-secondary data-[selected]:text-secondary-foreground data-[selected]:font-bold";
  return (
    <div
      className={`relative flex flex-row shrink-0 items-center bg-card ${pixels ? "h-8" : "h-4"}`}
    >
      <Hairline edge="bottom" />
      <TabList aria-label="Open files" className="flex flex-row self-stretch">
        {props.files.map((path) => (
          <Tab
            key={path}
            id={path}
            textValue={baseName(path)}
            className={({ isFocusVisible }) =>
              `relative px-3 rounded-none bg-card text-muted-foreground ${tone} ${isFocusVisible ? "underline" : ""}`
            }
          >
            {pixels ? (
              <SelectionIndicator className="absolute inset-x-0 top-0 h-4 border-t-2 border-primary" />
            ) : null}
            <span className="pixel:translate-y-[0.5lh]">{baseName(path)}</span>
          </Tab>
        ))}
      </TabList>
      <span className="flex-1" />
      <Button
        size="small"
        variant="quiet"
        aria-label={`Close ${baseName(props.active)}`}
        onPress={() => props.close(props.active)}
      >
        <Icon name="close" />
      </Button>
    </div>
  );
}

export function EditorLayout(): ReactElement {
  const [openFiles, setOpenFiles] = useState<readonly string[]>(["src/main.ts"]);
  const [active, setActive] = useState("src/main.ts");
  const [status, setStatus] = useState("Ready");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set(["src"]));
  const toggle = (id: string): void =>
    setExpanded(
      (now) => new Set(now.has(id) ? [...now].filter((key) => key !== id) : [...now, id]),
    );
  const { columns, rows } = useRenderContext().viewport;
  const wide = pageWidth(columns) >= 56;
  const open = (path: string): void => {
    if (!(path in FILES)) return;
    setOpenFiles((current) => (current.includes(path) ? current : [...current, path]));
    setActive(path);
    setStatus(`Opened ${path}`);
  };
  const close = (path: string): void => {
    const rest = openFiles.filter((entry) => entry !== path);
    setOpenFiles(rest);
    // The neighbour that takes its place, like a browser or an editor.
    if (active === path) setActive(rest[Math.min(openFiles.indexOf(path), rest.length - 1)] ?? "");
    setStatus(`Closed ${path}`);
  };
  const menu = (key: string | number): void => {
    if (key === "save") setStatus("Read only: nothing to save");
    else if (key === "close" && active === "") setStatus("Nothing to close");
    else if (key === "close") close(active);
    else if (key === "close-all") {
      setOpenFiles([]);
      setActive("");
      setStatus("Closed every file");
    }
  };
  const lineCount = (FILES[active] ?? "").split("\n").length;
  return (
    <div
      className="flex flex-col rounded-xl border border-border overflow-hidden bg-background"
      style={{ height: `${String(screenRows(rows))}rem` }}
    >
      <TitleBar menu={menu} />
      <div className={`flex flex-1 min-h-0 ${wide ? "flex-row" : "flex-col"}`}>
        <Tree
          aria-label="Files"
          expandedKeys={expanded}
          onExpandedChange={(keys) => setExpanded(new Set([...keys].map(String)))}
          onAction={(key) => (String(key) in FILES ? open(String(key)) : toggle(String(key)))}
          className={`flex flex-col rounded-none bg-card px-1 py-1 overflow-y-auto ${wide ? "w-[24ch] shrink-0" : "h-[6rem] shrink-0"}`}
        >
          {folder("src", ["src/main.ts", "src/app.tsx"])}
          {folder("docs", ["docs/README.md"])}
          {file("package.json")}
        </Tree>
        <div className="flex flex-col flex-1 min-w-0 min-h-0">
          {openFiles.length === 0 ? (
            <span className="whitespace-normal text-muted-foreground px-2 py-1">
              Open a file from the tree.
            </span>
          ) : (
            <Tabs
              selectedKey={active}
              onSelectionChange={(key) => {
                setActive(String(key));
                setStatus(String(key));
              }}
              className="flex flex-col gap-0 flex-1 min-h-0"
            >
              <FileTabs files={openFiles} active={active} close={close} />
              {openFiles.map((path) => (
                <TabPanel key={path} id={path} className="flex flex-col flex-1 min-h-0">
                  <CodePane source={FILES[path] ?? ""} />
                </TabPanel>
              ))}
            </Tabs>
          )}
        </div>
      </div>
      {/* The window's border takes the row below, so with pixels half a row down is the middle. */}
      <div className="flex flex-row shrink-0 gap-3 px-2 bg-card text-muted-foreground pixel:*:translate-y-[0.5lh]">
        <span {...ROLE.status} className="flex-1 min-w-0">
          {status}
        </span>
        <span>{active === "" ? "" : `${String(lineCount)} lines`}</span>
        <span>UTF-8</span>
        <span>read only</span>
      </div>
    </div>
  );
}
