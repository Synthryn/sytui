import type { ConsoleAppView } from "../../src/console/port.ts";
import type { ElementRecord } from "../../src/console/schema.ts";
import type { PageSource } from "../../src/console/sources.ts";
import type { SytuiFrameAccessibility } from "../../src/facade-types.ts";
import type { NativeAppliedCommit, NativeSessionHandle } from "../../src/host/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import type { VirtualCell, VirtualScreenSnapshot } from "../../src/testing-virtual-screen.ts";

/** Everything an app tells about the positions of one frame, by the test ids of its elements. */
export interface Report {
  /** What its handle, the frame and the inspector say of each element. */
  readonly elements: Readonly<Record<string, string>>;
  /** What a press hits, for each row: the element at each of its cells. */
  readonly hits: readonly string[];
  /** What the inspector says a press goes to, for some cells. */
  readonly pressed: readonly string[];
  /** The text on the screen and the colours of its cells. */
  readonly text: readonly string[];
  readonly colors: readonly string[];
  /** The element with the focus, if there is one. */
  readonly focused: readonly string[];
  /** Where the cursor is, if it shows. */
  readonly cursor: readonly string[];
  /** The selected text, line by line. */
  readonly selected: readonly string[];
}

export interface Watching {
  readonly view: ConsoleAppView | null;
  readonly commit: NativeAppliedCommit | null;
  readonly frame: SytuiFrameAccessibility | null;
  readonly session: NativeSessionHandle | null;
  readonly handles: ReadonlyMap<number, DirectHandle>;
  readonly page: PageSource;
  readonly screen: VirtualScreenSnapshot;
  readonly selected: string;
}

interface Rectangle {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

const rectangle = (rect: Rectangle | null | undefined): string =>
  rect === null || rect === undefined
    ? "none"
    : `${String(rect.column)},${String(rect.row)} ${String(rect.width)}x${String(rect.height)}`;

const inPixels = (rect: ElementRecord["pixels"]): string =>
  rect === null ? "none" : [rect.x, rect.y, rect.width, rect.height].join(",");

const ASKED = {
  kind: "elements",
  id: null,
  testId: null,
  role: null,
  name: null,
  text: null,
  at: null,
  styles: false,
  limit: 500,
} as const;

/** Equal neighbours as one: `b3*12`. */
function runs(items: readonly string[]): string {
  const found: { item: string; count: number }[] = [];
  for (const item of items) {
    const last = found.at(-1);
    if (last?.item === item) last.count += 1;
    else found.push({ item, count: 1 });
  }
  return found.map(({ item, count }) => `${item}*${String(count)}`).join(" ");
}

function elementsOf(watching: Watching, records: readonly ElementRecord[]): Report["elements"] {
  const names = new Map(records.map(({ id, testId }) => [id, testId ?? id]));
  const nodes = new Map(watching.frame?.nodes.map((node) => [node.testId, node]));
  const elements: Record<string, string> = {};
  for (const record of records) {
    const { testId, scroll, clippedBy } = record;
    if (testId === null) continue;
    const handle = watching.handles.get(Number(testId.slice(1)));
    const held = handle?.getScroll();
    const node = nodes.get(testId);
    const cutBy = clippedBy === null ? "none" : (names.get(clippedBy) ?? clippedBy);
    elements[testId] = [
      `rect ${rectangle(handle?.getRect())}`,
      `scroll ${JSON.stringify(held ?? null)}`,
      `frame ${rectangle(node?.rect)}`,
      `content ${rectangle(node?.contentRect)}`,
      `bounds ${rectangle(node?.bounds)}`,
      `box ${rectangle(record.box)}`,
      `shown ${rectangle(record.shown)} ${record.visibility} by ${cutBy}`,
      `pixels ${inPixels(record.pixels)} ${inPixels(node?.pixelRect ?? null)}`,
      `inspected scroll ${JSON.stringify(scroll)}`,
    ].join("; ");
  }
  return elements;
}

/** The element a press at a cell hits; raw text belongs to the element around it. */
function hitAt({ view, session }: Watching, column: number, row: number): string {
  const hit = session?.hitTest?.(column, row, null) ?? null;
  if (hit === null || view === null) return "-";
  let instance = view.direct.elementOf(BigInt(hit.target.node));
  while (instance !== undefined && typeof instance.props["data-testid"] !== "string") {
    instance = instance.parent ?? undefined;
  }
  const name = instance?.props["data-testid"];
  return typeof name === "string" ? name : "?";
}

const colorsOf = (cell: VirtualCell): string =>
  [cell.foreground, cell.background, cell.bold, cell.underline, cell.inverse].join("/");

export function reportOf(watching: Watching): Report {
  const { page, screen, commit } = watching;
  const records = [...page.elements(ASKED)];
  const { columns, rows } = commit ?? { columns: 0, rows: 0 };
  const names = new Map(records.map(({ id, testId }) => [id, testId ?? id]));
  const pressedAt = (column: number, row: number): string => {
    const at = { column, row };
    const told = [...page.elements({ ...ASKED, at })].map(({ testId, pointer }) => {
      const id = pointer?.id ?? null;
      return `${testId ?? "?"}>${id === null ? "-" : (names.get(id) ?? id)}`;
    });
    return `${String(column)},${String(row)} ${told.join(" ")}`;
  };
  const { cursor } = screen;
  return {
    elements: elementsOf(watching, records),
    hits: Array.from({ length: rows }, (_, row) =>
      runs(Array.from({ length: columns }, (__, column) => hitAt(watching, column, row))),
    ),
    pressed: Array.from({ length: rows }, (_, row) => pressedAt((row * 7 + 3) % columns, row)),
    text: screen.rows,
    colors: screen.cells.map((row) => runs(row.map(colorsOf))),
    focused: records.flatMap(({ focused, testId }) => (focused ? [testId ?? "?"] : [])),
    cursor: cursor.visible ? [`${String(cursor.column)},${String(cursor.row)}`] : [],
    selected: watching.selected === "" ? [] : watching.selected.split("\n"),
  };
}
