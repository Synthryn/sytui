import {
  Component,
  createElement,
  Fragment,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { DEFAULT_COMPONENT_THEME as THEME } from "../components/shared/tokens.ts";
import type { DirectHandle } from "../react/index.ts";
import {
  COLUMN_GAP,
  lostClasses,
  recordLines,
  styleTable,
  type RecordLine,
  type StyleRow,
  type StyleTable,
} from "./overlay-record.ts";
import type { Inspected, OverlayStore } from "./overlay-store.ts";
import type { ConsoleBox, ElementClass } from "./schema.ts";

/** What is shown, and who is told when it changes. */
type Shown = Pick<OverlayStore, "subscribe" | "snapshot">;

/** Told each element at the top of the overlay. */
export type OwnRoot = (handle: DirectHandle | null) => void;

/** The parts the overlay is made of. */
export interface OwnRoots {
  readonly mark: OwnRoot;
  readonly panel: OwnRoot;
}

// The values of SyTUI's own dark theme and not its classes: an app can give those other colours.
const PANEL = { backgroundColor: THEME["--color-card"], color: THEME["--color-foreground"] };
const TITLE = {
  backgroundColor: THEME["--color-primary"],
  color: THEME["--color-primary-foreground"],
};
const QUIET = { color: THEME["--color-muted-foreground"] };
const CUT = { color: THEME["--color-warning"] };
// Of middle lightness, so that light and dark text of the app both stay readable on them.
const MARK = THEME["--color-primary"];
const OTHER_MARK = "#0f766e";
const CUT_MARK = "#b45309";
/** Closer than this in red, green and blue, two colours look alike. */
const ALIKE = 96;

/** So wide that fields and styles can stand side by side. */
const WIDE = 72;
/** Of that width, what the fields get. */
const FIELDS_SHARE = 0.4;
const LABEL = 8;
/** What is left of a long value. */
const LEAST = 6;
/** The title and the keys. */
const FRAME_ROWS = 2;

export interface PanelLayout {
  readonly row: number;
  readonly height: number;
  /** Rows of the record that fit. */
  readonly room: number;
  /** The last line it can be scrolled to. */
  readonly most: number;
}

const between = (value: number, least: number, most: number): number =>
  Math.max(least, Math.min(most, value));

interface Parts {
  readonly fields: readonly RecordLine[];
  readonly styles: StyleTable;
  /** Said after the styles. */
  readonly lost: readonly ElementClass[];
  /** Cells of the fields beside the styles; null where the styles follow them. */
  readonly beside: number | null;
}

/** Side by side where each class still has its place, else the styles below the fields. */
function partsOf(inspected: Inspected): Parts {
  const fields = recordLines(inspected);
  const lost = lostClasses(inspected);
  const width = inspected.columns - 2;
  if (inspected.columns >= WIDE) {
    const beside = Math.floor(width * FIELDS_SHARE);
    const styles = styleTable(inspected, width - beside - COLUMN_GAP);
    if (styles.from > 0 || styles.rows.length === 1) return { fields, styles, lost, beside };
  }
  return { fields, styles: styleTable(inspected, width), lost, beside: null };
}

/** Lines of the fields above the styles: in two columns where the screen is wide. */
const fieldRows = ({ columns }: Inspected, { fields }: Parts): number =>
  columns >= WIDE ? Math.ceil(fields.length / 2) : fields.length;

function linesOf(inspected: Inspected): number {
  const parts = partsOf(inspected);
  const { fields, styles, lost, beside } = parts;
  const styled = styles.rows.length + lost.length;
  return beside === null ? fieldRows(inspected, parts) + styled : Math.max(fields.length, styled);
}

/** Above or below the element, wherever more rows are free, and over half the screen at least. */
export function panelLayout(inspected: Inspected): PanelLayout {
  const { rows, record } = inspected;
  const lines = linesOf(inspected);
  const above = between(record.box.row, 0, rows);
  const below = rows - between(record.box.row + record.box.height, 0, rows);
  const height = between(
    lines + FRAME_ROWS,
    Math.min(rows, FRAME_ROWS + 1),
    Math.max(above, below, Math.ceil(rows / 2)),
  );
  const room = Math.max(1, height - FRAME_ROWS);
  return {
    row: below >= height || below >= above ? rows - height : 0,
    height,
    room,
    most: Math.max(0, lines - room),
  };
}

/** Of `#rrggbb`, or of `rgb(r,g,b)` as a colour of the terminal's palette is told. */
const channels = (color: string): readonly number[] =>
  color.startsWith("#")
    ? [1, 3, 5].map((from) => Number.parseInt(color.slice(from, from + 2), 16))
    : (color.match(/\d+/gu) ?? []).map(Number);

function isAlike(one: string, other: string): boolean {
  const against = channels(other);
  return Math.hypot(...channels(one).map((value, index) => value - (against[index] ?? 0))) < ALIKE;
}

const text = (value: string, style?: object, className = "truncate"): ReactElement =>
  createElement("text", { className, ...(style === undefined ? {} : { style }) }, value);

function line({ label, value, note, warns }: RecordLine, index: number): ReactElement {
  return createElement(
    "view",
    { key: index, className: "flex flex-row gap-[1ch] h-[1lh] shrink-0 overflow-hidden" },
    text(label, { ...QUIET, minWidth: `${LABEL}ch` }, "shrink-0"),
    // The class explains more than a long value does, so the value is shortened first.
    text(value, { ...(warns === true ? CUT : {}), flexShrink: 1000, minWidth: `${LEAST}ch` }),
    note === undefined ? null : text(note, QUIET),
  );
}

/** A cell of a column: the same place in each line, whatever the letters are wide. */
const placed = (width: number, ...content: readonly ReactElement[]): ReactElement =>
  createElement(
    "view",
    {
      className: "flex flex-row gap-[1ch] h-[1lh] shrink-0 overflow-hidden",
      style: { width: `${width}ch` },
    },
    ...content,
  );

const styleLine =
  (table: StyleTable) =>
  ({ property, value, written, from }: StyleRow, index: number): ReactElement =>
    createElement(
      "view",
      {
        key: `style ${index}`,
        className: `flex flex-row gap-[${COLUMN_GAP}ch] h-[1lh] shrink-0 overflow-hidden`,
      },
      placed(table.property, text(property, QUIET)),
      placed(
        table.value,
        ...(value === "" ? [] : [text(value, { flexShrink: written === "" ? 1 : 0 })]),
        ...(written === "" ? [] : [text(written, QUIET)]),
      ),
      ...(table.from === 0 ? [] : [placed(table.from, text(from, QUIET))]),
    );

const lostLine = ({ name, to }: ElementClass, index: number): ReactElement =>
  createElement(
    "view",
    {
      key: `lost ${index}`,
      className: `flex flex-row gap-[${COLUMN_GAP}ch] h-[1lh] shrink-0 overflow-hidden`,
    },
    text(name, QUIET),
    text(`lost to ${to ?? "more than one class"}`, QUIET),
  );

/** What the keys do that lead on from here, each key with its word. */
function keysOf(
  { columns, ascii }: Inspected,
  { most }: PanelLayout,
  scrolled: number,
): readonly (readonly [key: string, does: string])[] {
  const left = most - scrolled;
  const page: readonly (readonly [string, string])[] =
    most === 0 ? [] : [left > 0 ? ["PgDn", `${left} more`] : ["PgUp", "back"]];
  return columns >= WIDE
    ? [
        ...page,
        [ascii ? "Up" : "↑", "around"],
        [ascii ? "Down" : "↓", "inside"],
        [ascii ? "Left Right" : "←→", "beside"],
        ["Tab", "next"],
        ["Esc", "close"],
      ]
    : [...page, [ascii ? "Arrows" : "↑↓←→", "move"], ["Esc", "close"]];
}

const keyLine = (keys: ReturnType<typeof keysOf>): ReactElement =>
  createElement(
    "view",
    { className: "flex flex-row gap-[2ch] px-[1ch] h-[1lh] shrink-0 overflow-hidden" },
    ...keys.map(([key, does]) =>
      createElement(
        "view",
        { key, className: "flex flex-row gap-[1ch] h-[1lh] shrink-0" },
        text(key, undefined, "shrink-0"),
        text(does, QUIET, "shrink-0"),
      ),
    ),
  );

/** The fields with `count` lines, what is over in a second column. */
function pairs(lines: readonly ReactElement[], count: number, width: number) {
  if (lines.length === count) return lines;
  const half = Math.floor((width - COLUMN_GAP) / 2);
  return lines.slice(0, count).map((first, index) => {
    const second = lines[count + index];
    return createElement(
      "view",
      {
        key: `fields ${index}`,
        className: `flex flex-row gap-[${COLUMN_GAP}ch] h-[1lh] shrink-0 overflow-hidden`,
      },
      placed(half, first),
      ...(second === undefined ? [] : [placed(half, second)]),
    );
  });
}

const group = (width: number, lines: readonly ReactElement[]): ReactElement =>
  createElement(
    "view",
    { className: "flex flex-col shrink-0", style: { width: `${width}ch` } },
    ...lines,
  );

function Panel({ inspected, own }: { readonly inspected: Inspected; readonly own: OwnRoot }) {
  const layout = panelLayout(inspected);
  const { record, columns } = inspected;
  const scrolled = Math.min(inspected.scrolled, layout.most);
  const parts = partsOf(inspected);
  const { fields, styles, lost, beside } = parts;
  const shownOf = (lines: readonly ReactElement[]): readonly ReactElement[] =>
    lines.slice(scrolled, scrolled + layout.room);
  const fieldLines = fields.map(line);
  const styleLines = [...styles.rows.map(styleLine(styles)), ...lost.map(lostLine)];
  const width = columns - 2;
  const above = pairs(fieldLines, fieldRows(inspected, parts), width);
  return createElement(
    "overlay",
    {
      ref: own,
      layer: "system",
      "aria-hidden": true,
      placementColumn: 0,
      placementRow: layout.row,
      className: "flex flex-col",
      style: { ...PANEL, width: `${columns}ch`, height: `${layout.height}lh` },
    },
    createElement(
      "view",
      {
        className: "flex flex-row gap-[1ch] px-[1ch] h-[1lh] shrink-0 overflow-hidden",
        style: { ...TITLE, width: `${columns}ch` },
      },
      text(record.tag, undefined, "shrink-0 font-bold"),
      text(record.name ?? record.text ?? record.testId ?? ""),
    ),
    createElement(
      "view",
      { className: `flex flex-row gap-[${COLUMN_GAP}ch] px-[1ch] grow min-h-0 overflow-hidden` },
      ...(beside === null
        ? [group(width, shownOf([...above, ...styleLines]))]
        : [
            group(beside, shownOf(fieldLines)),
            group(width - beside - COLUMN_GAP, shownOf(styleLines)),
          ]),
    ),
    keyLine(keysOf(inspected, layout, scrolled)),
  );
}

/** What is left of `box` without `shown`, which lies within it: above, below, left and right. */
function around(box: ConsoleBox, shown: ConsoleBox | null): readonly ConsoleBox[] {
  if (shown === null) return [box];
  const { row, height } = shown;
  const bottom = row + height;
  const right = shown.column + shown.width;
  return [
    { ...box, height: row - box.row },
    { ...box, row: bottom, height: box.row + box.height - bottom },
    { row, height, column: box.column, width: shown.column - box.column },
    { row, height, column: right, width: box.column + box.width - right },
  ];
}

/** Colours the cells of `box` that are beside the panel; what is drawn there stays readable. */
function mark(
  own: OwnRoot,
  inspected: Inspected,
  box: ConsoleBox,
  color: string,
  index = 0,
): ReactElement | null {
  const { columns, rows, graphics } = inspected;
  const column = between(box.column, 0, columns);
  const width = between(box.column + box.width, 0, columns) - column;
  // What is opened later lies on top, so a mark would cover the panel.
  const panel = panelLayout(inspected);
  const [top, bottom] = panel.row === 0 ? [panel.height, rows] : [0, panel.row];
  const row = between(box.row, top, bottom);
  const height = between(box.row + box.height, top, bottom) - row;
  if (width <= 0 || height <= 0) return null;
  return createElement("overlay", {
    key: `${color} ${index}`,
    ref: own,
    layer: "system",
    "aria-hidden": true,
    placementColumn: column,
    placementRow: row,
    style: {
      width: `${width}ch`,
      height: `${height}lh`,
      // Text of the app takes on the colour too, and under an opaque one it is gone.
      backgroundColor: `${color}${graphics ? "4d" : "80"}`,
      // No border, which makes a box of one row two rows high.
      ...(graphics
        ? {
            boxShadow: `inset 0 0 0 2px ${THEME[color === CUT_MARK ? "--color-warning" : "--color-ring"]}`,
          }
        : {}),
    },
  });
}

function Overlay({ store, own }: { readonly store: Shown; readonly own: OwnRoots }) {
  const inspected = useSyncExternalStore(store.subscribe, store.snapshot);
  if (inspected === null) return null;
  const { box, shown, visibility } = inspected.record;
  const color = inspected.grounds.some((ground) => isAlike(ground, MARK)) ? OTHER_MARK : MARK;
  return createElement(
    Fragment,
    null,
    visibility === "visible"
      ? null
      : around(box, shown).map((part, index) => mark(own.mark, inspected, part, CUT_MARK, index)),
    shown === null ? null : mark(own.mark, inspected, shown, color),
    createElement(Panel, { inspected, own: own.panel }),
  );
}

interface GuardProps {
  readonly failed: () => void;
  readonly children: ReactNode;
}

/** A fault of the overlay ends the overlay and not the app. */
class Guard extends Component<GuardProps, { readonly broken: boolean }> {
  override state = { broken: false };

  static getDerivedStateFromError(): { broken: boolean } {
    return { broken: true };
  }

  override componentDidCatch(): void {
    this.props.failed();
  }

  override render(): ReactNode {
    return this.state.broken ? null : this.props.children;
  }
}

export function overlayElement(store: Shown, own: OwnRoots, failed: () => void): ReactElement {
  return createElement(Guard, { failed, children: createElement(Overlay, { store, own }) });
}
