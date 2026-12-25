import { useRef, useState, type ReactElement } from "react";
import {
  Button,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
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
import { cellWidth, clipCells, wrapCode } from "./highlight.ts";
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

/** The key and the wheel steps of the code pane, in columns. */
const KEY_STEP = 4;

interface PaneKey {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
}

function HorizontalBar(props: {
  readonly room: number;
  readonly total: number;
  readonly left: number;
  readonly moveTo: (left: number) => void;
}): ReactElement {
  const { room, total, left, moveTo } = props;
  const hidden = total - room;
  const size = Math.max(1, Math.round((room * room) / total));
  const start = Math.round(((room - size) * left) / hidden);
  return (
    <span
      className="font-mono whitespace-pre text-muted-foreground"
      aria-hidden
      {...{
        onPointerDown: (event: { readonly button: string; readonly localColumn: number }) => {
          if (event.button === "primary") moveTo(Math.round((event.localColumn / room) * hidden));
        },
        onWheel: (event: DirectWheelEvent) => moveTo(left + Math.sign(event.deltaRow) * KEY_STEP),
      }}
    >
      {`${"─".repeat(start)}${"━".repeat(size)}${"─".repeat(room - size - start)}`}
    </span>
  );
}

/** Lines never wrap; the pane scrolls sideways instead. */
function CodePane(props: { source: string }): ReactElement {
  const lines = props.source.split("\n");
  const gutter = String(lines.length).length;
  const pane = useRef<DirectHandle | null>(null);
  const [width, setWidth] = useState(0);
  const [offset, setOffset] = useState(0);
  const longest = Math.max(...lines.map(cellWidth));
  // Padding takes one column on each side and the gutter its digits and a two column gap.
  // Before the first layout the width is unknown: draw whole lines (the pane clips them), not one column.
  const room = width === 0 ? Math.max(1, longest) : Math.max(1, width - 2 - gutter - 2);
  const hidden = Math.max(0, longest - room);
  const left = Math.min(offset, hidden);
  const moveTo = (to: number): void => setOffset(Math.max(0, Math.min(hidden, to)));
  const measure = (): void => {
    const rect = pane.current?.getRect() ?? null;
    if (rect !== null && rect.width !== width) setWidth(rect.width);
  };
  const onKeyDown = (event: PaneKey): void => {
    const to =
      event.key === "ArrowLeft"
        ? left - KEY_STEP
        : event.key === "ArrowRight"
          ? left + KEY_STEP
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? hidden
              : null;
    if (to === null || event.modifiers.length > 0) return;
    event.preventDefault();
    moveTo(to);
  };
  // A pane with nothing to scroll down turns the wheel sideways; otherwise the wheel scrolls down and up.
  const onWheel = (event: DirectWheelEvent): void => {
    const scroll = pane.current?.getScroll() ?? null;
    const view = pane.current?.getRect() ?? null;
    if (scroll !== null && view !== null && scroll.extent.height > view.height) {
      if (pane.current !== null) event.scroll(pane.current);
    } else moveTo(left + Math.sign(event.deltaRow) * KEY_STEP);
  };
  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div
        {...ROLE.region}
        aria-label="Code"
        className="flex flex-col flex-1 min-h-0 overflow-y-auto px-1 py-1"
        tabIndex={0}
        {...{ ref: pane, onLayoutChange: measure, onKeyDown, onWheel }}
      >
        {lines.map((line, index) => (
          <div key={index} className="flex flex-row gap-2">
            <span className="font-mono whitespace-pre text-muted-foreground">
              {String(index + 1).padStart(gutter)}
            </span>
            <div className="flex flex-row">
              {clipCells(wrapCode(line, Number.MAX_SAFE_INTEGER)[0] ?? [], left, left + room).map(
                (token, at) => (
                  <span key={at} className={`font-mono whitespace-pre ${CODE_COLOR[token.kind]}`}>
                    {token.text}
                  </span>
                ),
              )}
            </div>
          </div>
        ))}
      </div>
      {hidden > 0 ? (
        <div className="flex flex-row px-1">
          <span className="font-mono whitespace-pre">{" ".repeat(gutter + 2)}</span>
          <HorizontalBar room={room} total={longest} left={left} moveTo={moveTo} />
        </div>
      ) : null}
    </div>
  );
}

/** The title bar with the File menu. */
function FileBar(props: { menu: (key: string | number) => void }): ReactElement {
  return (
    <div className="flex flex-row items-center gap-2 px-2 bg-card">
      <MenuTrigger>
        <Button size="small" variant="secondary">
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
      <span className="flex-1 min-w-0 text-center text-muted-foreground">demo — SyTUI</span>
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
    if (key === "save") setStatus(active === "" ? "Nothing to save" : `Saved ${active}`);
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
      <FileBar menu={menu} />
      <div className={`flex flex-1 min-h-0 ${wide ? "flex-row" : "flex-col"}`}>
        <Tree
          aria-label="Files"
          expandedKeys={expanded}
          onExpandedChange={(keys) => setExpanded(new Set([...keys].map(String)))}
          onAction={(key) => (String(key) in FILES ? open(String(key)) : toggle(String(key)))}
          className={`flex flex-col bg-card px-1 py-1 overflow-y-auto ${wide ? "w-[24ch] shrink-0" : "h-[6rem] shrink-0"}`}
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
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="flex flex-row items-center gap-1">
                <TabList aria-label="Open files">
                  {openFiles.map((path) => (
                    <Tab
                      key={path}
                      id={path}
                      className={({ isSelected }) =>
                        `px-3 rounded-t-lg ${isSelected ? "bg-background text-foreground font-bold" : "bg-card text-muted-foreground"}`
                      }
                    >
                      {baseName(path)}
                    </Tab>
                  ))}
                </TabList>
                <Button
                  size="small"
                  variant="quiet"
                  aria-label={`Close ${baseName(active)}`}
                  onPress={() => close(active)}
                >
                  ×
                </Button>
              </div>
              {openFiles.map((path) => (
                <TabPanel key={path} id={path} className="flex flex-col flex-1 min-h-0">
                  <CodePane source={FILES[path] ?? ""} />
                </TabPanel>
              ))}
            </Tabs>
          )}
        </div>
      </div>
      <div className="flex flex-row gap-3 px-2 bg-card text-muted-foreground">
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
