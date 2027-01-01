import type { Inspected } from "./overlay-store.ts";
import type { ConsoleBox, ElementClass, ElementRecord } from "./schema.ts";

/** One line of the overlay. */
export interface RecordLine {
  readonly label: string;
  readonly value: string;
  /** Said more quietly after the value. */
  readonly note?: string;
  readonly warns?: boolean;
}

const place = ({ column, row, width, height }: ConsoleBox): string =>
  `${width} x ${height} at ${column},${row}`;

/** An element in a few words: its tag, and what tells it from others of its kind. */
const nameOf = ({ tag, testId, name, id }: ElementRecord): string =>
  [tag, testId ?? name, `(id ${id})`].filter((part) => part !== null).join(" ");

function stateOf({ state, focused }: ElementRecord): string {
  const words = [
    focused ? "focused" : "",
    state?.disabled === true ? "disabled" : "",
    state?.selected === true ? "selected" : "",
    ...(["checked", "expanded"] as const).map((name) => {
      const value = state?.[name] ?? null;
      return value === null ? "" : value === true ? name : `${name}: ${String(value)}`;
    }),
  ];
  return words.filter((word) => word !== "").join(", ");
}

/** What is on screen of it, and what takes the rest. */
function shownLines({ record, cutter }: Inspected): readonly RecordLine[] {
  const { visibility, shown, clippedBy } = record;
  if (visibility === "visible") return [];
  const by =
    cutter !== null
      ? nameOf(cutter)
      : clippedBy === "screen"
        ? "the edge of the screen"
        : "not known";
  return [
    { label: "shown", value: shown === null ? "nothing" : place(shown), warns: true },
    { label: "cut by", value: by, warns: true },
  ];
}

const line = (label: string, value: string | null): readonly RecordLine[] =>
  value === null || value === "" ? [] : [{ label, value }];

/** The element's record in lines; a field that holds nothing has none. */
export function recordLines(inspected: Inspected): readonly RecordLine[] {
  const { record } = inspected;
  const { pixels, scroll } = record;
  // What explains a wrong screen comes first: on a small one the rest has to be scrolled to.
  return [
    {
      label: "box",
      value: place(record.box),
      ...(pixels === null
        ? {}
        : { note: `${pixels.width} x ${pixels.height} px at ${pixels.x},${pixels.y}` }),
    },
    ...shownLines(inspected),
    ...line("state", stateOf(record)),
    ...line("value", record.redacted ? "hidden" : record.value),
    ...line(
      "scroll",
      scroll === null ? null : `${scroll.x},${scroll.y} of ${scroll.width} x ${scroll.height}`,
    ),
    ...line("in", record.component),
    ...line("role", record.role),
    ...line("name", record.name),
    ...line("test id", record.testId),
    ...line("text", record.text === record.name ? null : record.text),
    { label: "id", value: record.id },
  ];
}

/** One line of the styles: property, value and class, each in a column of its own. */
export interface StyleRow {
  readonly property: string;
  readonly value: string;
  /** What the class has written, where the engine makes something else of it and it fits. */
  readonly written: string;
  readonly from: string;
}

export interface StyleTable {
  /** Cells of each column; no class column where the classes stand below their values. */
  readonly property: number;
  readonly value: number;
  readonly from: number;
  readonly rows: readonly StyleRow[];
}

/** The classes of which nothing is left. */
export const lostClasses = ({ record }: Inspected): readonly ElementClass[] =>
  (record.classes ?? []).filter(({ state }) => state === "lost");

/** Between two columns. */
export const COLUMN_GAP = 2;
/** A class this long is told from others; with less room it gets a line of its own. */
const LEAST_CLASS = 12;
/** A longer value is cut before its class moves: the lines of all others would pay for it. */
const MOST_VALUE = 32;

const NARROW = /[iljI.,:;'|! ]/u;
const SLIM = /[ftr()[\]-]/u;
const BROAD = /[mwMW@%]/u;

/** About the cells of `text` in a proportional font. */
function spread(text: string): number {
  let cells = 0;
  for (const letter of text) {
    cells += NARROW.test(letter) ? 0.5 : SLIM.test(letter) ? 0.8 : BROAD.test(letter) ? 1.5 : 1.1;
  }
  return cells;
}

/** Cells that hold the longest of `texts`. */
const cellsFor = (texts: readonly string[], graphics: boolean): number =>
  Math.ceil(texts.reduce((most, text) => Math.max(most, graphics ? spread(text) : text.length), 0));

const both = ({ value, written }: StyleRow): string => `${value} ${written}`.trimEnd();

/**
 * The styles in `width` cells. The value has the first right to the room, then the class, then what
 * is written beside a computed value.
 */
export function styleTable({ record, graphics }: Inspected, width: number): StyleTable {
  const { styles } = record;
  const rows = (styles ?? []).map(({ property, value, computed, from }): StyleRow => ({
    property,
    value: computed?.text ?? value,
    written: computed === null || computed.text === value ? "" : `(${value})`,
    from: from ?? "not known",
  }));
  if (rows.length === 0) {
    const value = styles === null ? "not known" : "none";
    const only = { property: "styles", value, written: "", from: "" };
    return { property: only.property.length, value: value.length, from: 0, rows: [only] };
  }
  const property = cellsFor(
    rows.map((row) => row.property),
    graphics,
  );
  const room = Math.max(1, width - property - COLUMN_GAP);
  // What is only written can be long, and is cut before the values the engine tells.
  const told = (styles ?? []).flatMap(({ computed }) => (computed === null ? [] : [computed.text]));
  const values = told.length > 0 ? told : rows.map(({ value }) => value);
  const needed = Math.min(cellsFor(values, graphics), MOST_VALUE);
  const classes = cellsFor(
    rows.map(({ from }) => from),
    graphics,
  );
  const left = room - needed - COLUMN_GAP;
  /** Without what is written where the value leaves too little room for all of it. */
  const fitted = (cells: number): readonly StyleRow[] =>
    rows.map((row) => (cellsFor([both(row)], graphics) > cells ? { ...row, written: "" } : row));
  if (left < Math.min(classes, LEAST_CLASS)) {
    return {
      property,
      value: room,
      from: 0,
      rows: fitted(room).flatMap((row) => [
        { ...row, from: "" },
        { property: "", value: "", written: row.from, from: "" },
      ]),
    };
  }
  const from = Math.min(classes, left);
  const value = Math.min(cellsFor(rows.map(both), graphics), room - from - COLUMN_GAP);
  return { property, value, from, rows: fitted(value) };
}
