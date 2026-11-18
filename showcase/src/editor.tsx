import { useState, type ReactElement } from "react";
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
  type TreeItemRenderProps,
} from "sytui";
import { pageWidth, screenRows } from "./app-page.ts";
import { wrapCode } from "./highlight.ts";
import { CODE_COLOR, ROLE } from "./page.tsx";

const FILES: Readonly<Record<string, string>> = {
  "src/main.ts": [
    'import { run } from "sytui";',
    'import { App } from "./app.tsx";',
    "",
    "// Start the app on the terminal and wait for it to exit.",
    "const handle = run(<App />);",
    "await handle.waitUntilExit();",
  ].join("\n"),
  "src/app.tsx": [
    'import { useState } from "react";',
    'import { Button } from "sytui";',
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

/** The code of one buffer: a line-number gutter and highlighted lines, scrolling inside its pane. */
function CodePane(props: { source: string }): ReactElement {
  const lines = props.source.split("\n");
  const gutter = String(lines.length).length;
  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-y-auto px-1 py-1">
      {lines.map((line, index) => (
        <div key={index} className="flex flex-row gap-2">
          <span className="whitespace-pre text-muted-foreground">
            {String(index + 1).padStart(gutter)}
          </span>
          <div className="flex flex-row">
            {(wrapCode(line, Number.MAX_SAFE_INTEGER)[0] ?? []).map((token, at) => (
              <span key={at} className={`whitespace-pre ${CODE_COLOR[token.kind]}`}>
                {token.text}
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** An editor window: title bar with the File menu, a file tree, tabbed code panes and a status bar, sized to the terminal. */
export function EditorLayout(): ReactElement {
  const [openFiles, setOpenFiles] = useState<readonly string[]>(["src/main.ts"]);
  const [active, setActive] = useState("src/main.ts");
  const [status, setStatus] = useState("Ready");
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
  const lineCount = (FILES[active] ?? "").split("\n").length;
  return (
    <div
      className="flex flex-col rounded-xl border border-border overflow-hidden bg-background"
      style={{ height: `${String(screenRows(rows))}rem` }}
    >
      <div className="flex flex-row items-center gap-2 px-2 bg-card">
        <MenuTrigger>
          <Button size="sm" variant="secondary">
            File
          </Button>
          <Popover className="bg-card border border-ring rounded-lg">
            <Menu aria-label="File" onAction={menu} className="bg-card">
              <MenuItem id="save">Save</MenuItem>
              <MenuItem id="close">Close tab</MenuItem>
              <MenuItem id="close-all">Close all</MenuItem>
            </Menu>
          </Popover>
        </MenuTrigger>
        <span className="flex-1 min-w-0 text-center text-muted-foreground">demo - SyTUI</span>
      </div>
      <div className={`flex flex-1 min-h-0 ${wide ? "flex-row" : "flex-col"}`}>
        <Tree
          aria-label="Files"
          defaultExpandedKeys={["src"]}
          onAction={(key) => open(String(key))}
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
              onSelectionChange={(key) => setActive(String(key))}
              className="flex flex-col flex-1 min-h-0"
            >
              <TabList aria-label="Open files">
                {openFiles.map((path) => (
                  <Tab key={path} id={path}>
                    {baseName(path)}
                  </Tab>
                ))}
              </TabList>
              {openFiles.map((path) => (
                <TabPanel key={path} id={path} className="flex flex-col flex-1 min-h-0">
                  <CodePane source={FILES[path] ?? ""} />
                </TabPanel>
              ))}
            </Tabs>
          )}
        </div>
      </div>
      <div className="flex flex-row gap-3 px-2 bg-primary text-primary-foreground">
        <span {...ROLE.status} className="flex-1 min-w-0">
          {status}
        </span>
        <span>{active === "" ? "" : `${String(lineCount)} lines`}</span>
        <span>UTF-8</span>
      </div>
    </div>
  );
}
