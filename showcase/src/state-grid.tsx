import type { ReactElement } from "react";
import type { AxisValue, StateAxes } from "./docs/shared/axes.ts";
import { CAPTION, Hairline, Panel, STAGE, useLook } from "./chrome.tsx";

const longest = (values: readonly AxisValue[]): number =>
  values.reduce((most, value) => Math.max(most, value.label.length), 0);

/** `values` in bands of equal length, as few as fit `per` a band. */
function bandsOf<T>(values: readonly T[], per: number): T[][] {
  const bands = Math.ceil(values.length / Math.max(1, per));
  const size = Math.ceil(values.length / bands);
  return Array.from({ length: bands }, (_, at) => values.slice(at * size, (at + 1) * size));
}

const ch = (cells: number): { width: string } => ({ width: `${String(cells)}ch` });

interface Columns {
  readonly row: number;
  readonly cell: number;
}

/** One size: its name and the column heads, then a line for each row. The heads stay near their columns. */
function Block(props: {
  title: string;
  size: AxisValue;
  across: readonly AxisValue[];
  down: readonly AxisValue[];
  columns: Columns;
  first: boolean;
  tall: number | undefined;
  specimen: (size: AxisValue, across: AxisValue, down: AxisValue) => ReactElement | null;
}): ReactElement {
  const { size, across, down, columns } = props;
  const { pixels } = useLook();
  const small = pixels ? "text-sm" : "";
  // On cells the focus ring of a tall control takes the row above and below it: two rings need two rows.
  const gap = pixels || size.id === "small" ? "gap-4" : "gap-[2lh]";
  return (
    <div className="relative flex flex-col">
      {props.first ? null : <Hairline edge="top" />}
      <div
        className={`relative flex flex-row items-center px-4 ${pixels ? "min-h-8" : "min-h-12"}`}
      >
        <Hairline edge="bottom" />
        <div className="shrink-0" style={ch(columns.row)}>
          <span className={`font-medium text-foreground ${small}`}>{props.title}</span>
        </div>
        {across.map((head) => (
          <div key={head.id} className="shrink-0" style={ch(columns.cell)}>
            <span className={pixels ? CAPTION : "text-muted-foreground"}>{head.label}</span>
          </div>
        ))}
      </div>
      <div
        className={`flex flex-col px-4 ${gap} ${pixels ? "mx-1 mb-1 rounded-lg py-4" : "py-4"} ${STAGE}`}
      >
        {down.map((line) => (
          <div
            key={line.id}
            className="flex flex-row items-center"
            {...(props.tall === undefined
              ? {}
              : { style: { minHeight: `${String(props.tall)}lh` } })}
          >
            <div className="shrink-0" style={ch(columns.row)}>
              <span className={`text-muted-foreground ${small}`}>
                {down.length > 1 ? line.label : ""}
              </span>
            </div>
            {across.map((head) => (
              <div
                key={head.id}
                className="flex flex-row shrink-0 pr-[2ch]"
                style={ch(columns.cell)}
              >
                {props.specimen(size, head, line) ?? (
                  <span className="text-muted-foreground">–</span>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Rows times sizes times states, all of them, side by side. A narrow window folds the columns into bands. */
export function StateGrid({ axes, name }: { axes: StateAxes; name: string }): ReactElement {
  const { width, pixels } = useLook();
  const sizes = sizesOn(axes, pixels);
  const turned = axes.across === "rows";
  const states = axes.states.filter((state) => state.playOnly !== true);
  const across = turned ? axes.rows : states;
  const down = turned ? states : axes.rows;
  const row = Math.max(longest(sizes), down.length > 1 ? longest(down) : 0) + 4;
  const room = width - 4 - row;
  const bands = bandsOf(across, Math.floor(room / axes.cell));
  const cell = Math.max(axes.cell, Math.floor(room / (bands[0]?.length ?? 1)));
  const specimen = (at: AxisValue, head: AxisValue, line: AxisValue): ReactElement | null => {
    const state = axes.states.find((candidate) => candidate.id === (turned ? line : head).id);
    return state === undefined
      ? null
      : axes.render({ row: (turned ? head : line).id, size: at.id, state });
  };
  return (
    // The specimens are pictures of states, so Tab passes them all. The mark is what the library's
    // own one-stop widgets set; it has no public name yet.
    <div className="flex flex-col" data-content-out-of-tab-order="true">
      <Panel label={`${name} states`}>
        {sizes.flatMap((size, order) =>
          bands.map((columns, at) => (
            <Block
              key={`${size.id}-${String(at)}`}
              title={at === 0 ? size.label : ""}
              size={size}
              across={columns}
              down={down}
              columns={{ row, cell }}
              first={order === 0 && at === 0}
              tall={axes.tall}
              specimen={specimen}
            />
          )),
        )}
      </Panel>
    </div>
  );
}

const part = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

const plural = (noun: string): string => (noun.endsWith("s") ? noun : `${noun}s`);

/** The sizes this route tells apart. */
export const sizesOn = (axes: StateAxes, pixels: boolean): readonly AxisValue[] =>
  pixels ? axes.sizes.filter((size) => size.cellsOnly !== true) : axes.sizes;

/** A grid of one cell would only repeat the playground's specimen. */
export const hasGrid = (axes: StateAxes): boolean =>
  axes.gridless !== true &&
  axes.rows.length *
    axes.sizes.length *
    axes.states.filter((state) => state.playOnly !== true).length >
    1;

/** "4 variants, 4 sizes, 6 states": what the grid holds. */
export function countOf(axes: StateAxes, pixels = false): string {
  const row = axes.rowName.toLowerCase();
  const size = axes.sizeName?.toLowerCase() ?? "size";
  return [
    // A row or size name such as "Keys" is already a plural.
    ...(axes.rows.length === 1 ? [] : [part(axes.rows.length, row, plural(row))]),
    // Icon's rows are its sizes; "1 size" beside them would contradict it.
    ...(row === "size" ? [] : [part(sizesOn(axes, pixels).length, size, plural(size))]),
    part(axes.states.filter((state) => state.playOnly !== true).length, "state", "states"),
  ].join(" · ");
}
