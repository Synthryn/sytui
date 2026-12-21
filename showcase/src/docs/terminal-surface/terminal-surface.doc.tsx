import type { ComponentDoc } from "../shared/doc.ts";
import { TerminalSurface, type CellSurfaceFrame } from "@synthryn/sytui";

const DIGEST = "0".repeat(64);
const COLUMNS = 56;

const styles: CellSurfaceFrame["styles"] = [
  { id: "1", foreground: "default", background: "default", attributes: [] },
  { id: "2", foreground: "gray", background: "default", attributes: [] },
  { id: "3", foreground: "cyan", background: "default", attributes: ["bold"] },
  { id: "4", foreground: "magenta", background: "default", attributes: [] },
  { id: "5", foreground: "green", background: "default", attributes: ["bold"] },
  { id: "6", foreground: "yellow", background: "default", attributes: ["bold"] },
  { id: "7", foreground: "yellow", background: "default", attributes: [] },
];

/** One row of the terminal: runs of text, each with the id of its style (plain when omitted). */
type Line = readonly (readonly [text: string, styleId?: string])[];

const pass = (file: string, tests: string, time: string): Line => [
  [" PASS ", "5"],
  [" " + file.padEnd(28)],
  [tests.padEnd(12), "2"],
  [time.padStart(6), "2"],
];

const session: readonly Line[] = [
  [["app", "3"], [" on ", "2"], ["main", "4"], [" $ ", "5"], ["npm test"]],
  [],
  pass("test/router.test.ts", "(12 tests)", "184ms"),
  pass("test/session.test.ts", "(31 tests)", "406ms"),
  [
    [" WARN ", "6"],
    [" test/cache.test.ts: 1 test skipped", "7"],
  ],
  pass("test/render.test.ts", "(48 tests)", "1.21s"),
  [],
  [
    [" Tests  ", "2"],
    ["91 passed", "5"],
    [" | ", "2"],
    ["1 skipped", "7"],
    [" (92)", "2"],
  ],
];

/** One span and one head cell per character, then empty cells to the right edge. */
function shellFrame(lines: readonly Line[]): CellSurfaceFrame {
  const spans: CellSurfaceFrame["spans"][number][] = [];
  const cells: CellSurfaceFrame["cells"][number][] = [];
  lines.forEach((line, row) => {
    const start = cells.length;
    for (const [text, styleId = "1"] of line) {
      for (const char of text) {
        const id = String(spans.length + 1);
        spans.push({
          id,
          row,
          startColumn: cells.length - start,
          width: 1,
          text: char,
          styleId,
          linkId: null,
          semanticOwner: "1",
          hitOwner: null,
          sourceStart: null,
          sourceEnd: null,
        });
        cells.push({ kind: "head", spanId: id });
      }
    }
    while (cells.length - start < COLUMNS) {
      cells.push({ kind: "empty", styleId: "1", linkId: null });
    }
  });
  return {
    spec: { contractId: "CellFrame", revision: "0.6" },
    frameId: "1",
    sceneRevision: "1",
    columns: COLUMNS,
    rows: lines.length,
    unicodeProfileHash: DIGEST,
    themeProfileHash: DIGEST,
    cursor: null,
    styles,
    links: [],
    spans,
    cells,
    frameHash: DIGEST,
  };
}

const frame = shellFrame(session);

// #region demo
// `frame` is a CellFrame: the grid of styled cells a child terminal emulator produces.
const Demo = () => (
  <div className="flex-col w-fit overflow-hidden rounded-lg border border-border">
    <div className="flex-row bg-muted px-1">
      <span className="font-mono text-muted-foreground">build shell</span>
    </div>
    <TerminalSurface
      frame={frame}
      label="build shell"
      className="flex-col overflow-hidden bg-[#18181b] px-1 text-[#e4e4e7]"
    />
  </div>
);
// #endregion

// #region variant: Loading
const LoadingExample = () => <TerminalSurface label="build shell" columns={20} rows={2} />;
// #endregion

const doc: ComponentDoc = {
  name: "TerminalSurface",
  slug: "terminal-surface",
  group: "Media",
  description:
    "Shows a child terminal's cell frame, with its colors and attributes, as rows of text in a native custom surface.",
  Demo,
  variants: [
    {
      title: "Loading",
      Demo: LoadingExample,
      source: `const LoadingExample = () => <TerminalSurface label="build shell" columns={20} rows={2} />;`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    { name: "frame", type: "CellFrame | null", description: "The child's current frame." },
    {
      name: "surface",
      type: "CellSurface",
      description: "An admitted cell surface; its frame is read on every render.",
    },
    {
      name: "controller",
      type: "TerminalSurfaceControllerLike",
      description: "Supplies frame, scrollback, state and viewport from its snapshot.",
    },
    {
      name: "scrollback",
      type: "readonly string[]",
      description: "Plain-text rows above the frame.",
    },
    {
      name: "state",
      type: "TerminalSurfaceState",
      default: '"running" | "loading"',
      description: "Lifecycle of the child; only running and exited show the frame.",
    },
    {
      name: "command",
      type: "string",
      description:
        "Runs this executable (never through a shell) on its own PTY in the surface, for example `lazygit` or `nvim`. The child's output reaches only the surface, never the parent terminal; unmounting ends its whole process group.",
    },
    {
      name: "args",
      type: "readonly string[]",
      default: "[]",
      description: "Arguments of `command`.",
    },
    {
      name: "cwd",
      type: "string",
      description: "Working directory of `command`; the app's by default.",
    },
    {
      name: "escapeChord",
      type: "string",
      default: '"ctrl+\\\\"',
      description:
        "While the surface has focus every key and pointer report goes to the child except this chord, which returns focus to the app.",
    },
    {
      name: "onEscape",
      type: "() => void",
      description: "Called after the escape chord moved focus out of the surface.",
    },
    {
      name: "onExit",
      type: "(exit: { code, signal }) => void",
      description: "Called once when the child ends by itself.",
    },
    { name: "error", type: "string", description: "Shown when the state is failed." },
    { name: "label", type: "string", default: '"terminal"', description: "Accessible name." },
    {
      name: "loadingLabel",
      type: "string",
      default: '"loading terminal..."',
      description: "Shown while loading.",
    },
    {
      name: "exitedLabel",
      type: "string",
      default: '"terminal exited"',
      description: "Shown when the child exited without a frame.",
    },
    {
      name: "errorLabel",
      type: "string",
      default: '"terminal unavailable"',
      description: "Shown when failed without an `error`.",
    },
    {
      name: "unsupportedLabel",
      type: "string",
      default: '"terminal unsupported"',
      description: "Shown when unsupported.",
    },
    {
      name: "closedLabel",
      type: "string",
      default: '"terminal closed"',
      description: "Shown when closed.",
    },
    {
      name: "columns",
      type: "number",
      description: "Width in cells; default the frame's columns.",
    },
    { name: "rows", type: "number", description: "Height in cells; default the frame's rows." },
    {
      name: "offsetRow",
      type: "number",
      default: "0",
      description: "The first row of scrollback plus frame the box shows.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex-col overflow-hidden"',
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations; the box size always wins.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The surface's host element." },
  ],
  renderProps: [
    { name: "isDisabled", type: "boolean", description: "No frame is shown." },
    {
      name: "state",
      type: "TerminalSurfaceState",
      description: "Lifecycle of the child terminal.",
    },
  ],
  dataAttributes: [
    { name: "data-state", description: "The lifecycle state." },
    { name: "data-disabled", description: "Present while no frame is shown." },
  ],
  keys: [],
  a11y: {
    role: "region",
    name: "label",
    states: ["disabled while no frame is shown"],
    notes: ["The value reports state, size and scrollback rows."],
  },
  source: `// \`frame\` is a CellFrame: the grid of styled cells a child terminal emulator produces.
const Demo = () => (
  <div className="flex-col w-fit overflow-hidden rounded-lg border border-border">
    <div className="flex-row bg-muted px-1">
      <span className="font-mono text-muted-foreground">build shell</span>
    </div>
    <TerminalSurface
      frame={frame}
      label="build shell"
      className="flex-col overflow-hidden bg-[#18181b] px-1 text-[#e4e4e7]"
    />
  </div>
);`,
};

export default doc;
