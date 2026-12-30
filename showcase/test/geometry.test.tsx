import { afterEach, describe, expect, it } from "vitest";
import { render, type RenderResult, type TestHandle } from "@synthryn/sytui/testing";
import { componentThemeCss } from "@synthryn/sytui";
import { COMPONENT_DOCS } from "../src/docs/docs-registry.ts";
import { ENTRIES, Showcase } from "../src/index.tsx";
import type { AxisValue, StateAxes, StateValue } from "../src/docs/shared/axes.ts";

/** Rows of one control of each size on the cell route. */
const HEIGHT: Readonly<Record<string, number>> = { small: 1, default: 3, large: 3, icon: 3 };
/** Roles whose accessible name is the label they draw. */
const LABELLED = [
  "button",
  "checkbox",
  "link",
  "menuitem",
  "option",
  "radio",
  "switch",
  "tab",
] as const;
/** Roles that are a control of their own box. */
const CONTROLS = [...LABELLED, "combobox", "searchbox", "textbox"] as const;
/** Words and figures; borders, rings and drawn glyphs change with the room a specimen has. */
const WORDS = /[\p{L}\p{N}]+/gu;
/** Borders and rounded ends beside a label are not part of it. */
const LINES = /[│┃▐▌▄▀╭╮╰╯─]/gu;
/** Wider than any grid column: what a specimen says when nothing hems it in. */
const UNBOUND = 100;

type Box = NonNullable<TestHandle["bounds"]>;
interface Cell {
  readonly id: string;
  readonly row: string;
  readonly state: StateValue;
}
interface Drawn extends Cell {
  readonly box: Box;
  readonly text: string;
  /** The same specimen with room to spare. */
  readonly unbound: string;
  readonly controls: readonly TestHandle[];
}

const mounted: RenderResult[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

const inside = (box: Box, { column, row }: Box): boolean =>
  row >= box.row &&
  row < box.row + box.height &&
  column >= box.column &&
  column < box.column + box.width;

/** Whether two boxes share cells without one lying inside the other. */
function overlaps(a: Box, b: Box): boolean {
  const meet =
    a.column < b.column + b.width &&
    b.column < a.column + a.width &&
    a.row < b.row + b.height &&
    b.row < a.row + a.height;
  const nested = [
    [a, b],
    [b, a],
  ].some(
    ([outer, inner]) =>
      outer !== undefined &&
      inner !== undefined &&
      inside(outer, inner) &&
      inner.column + inner.width <= outer.column + outer.width &&
      inner.row + inner.height <= outer.row + outer.height,
  );
  return meet && !nested;
}

/** The words `spare` says that `text` does not, each as often as it is missing. */
function lost(text: string, spare: string): string[] {
  const shown: string[] = [...(text.match(WORDS) ?? [])];
  return (spare.match(WORDS) ?? []).filter((word) => {
    const at = shown.indexOf(word);
    if (at >= 0) shown.splice(at, 1);
    return at < 0;
  });
}

function boxOf(handle: TestHandle): Box {
  if (handle.bounds === null) throw new Error(`${handle.name ?? handle.text} is not on the screen`);
  return handle.bounds;
}

/** Every row of the page in every state it has, at one size, at the grid's column and unbound. */
async function draw(axes: StateAxes, size: AxisValue) {
  const cells = axes.rows.flatMap((row) =>
    axes.states.flatMap((state) => {
      if (state.playOnly === true) return [];
      const node = axes.render({ row: row.id, size: size.id, state });
      return node === null ? [] : [{ id: `${row.id}/${state.id}`, row: row.id, state, node }];
    }),
  );
  // The grid gives a specimen its column less the two cells between columns.
  const view = await render(
    <div className="flex flex-col items-start gap-[2lh] pt-4">
      {cells.map(({ id, node }) => (
        <div key={id} className="flex flex-row items-start gap-[4ch]">
          <div
            data-testid={id}
            className="flex flex-row shrink-0"
            style={{ width: `${String(axes.cell - 2)}ch` }}
          >
            {node}
          </div>
          <div
            data-testid={`${id}/unbound`}
            className="flex flex-row shrink-0"
            style={{ width: `${String(UNBOUND)}ch` }}
          >
            {node}
          </div>
        </div>
      ))}
    </div>,
    {
      columns: axes.cell + UNBOUND + 4,
      rows: cells.length * 24 + 8,
      tailwind: { theme: componentThemeCss() },
    },
  );
  mounted.push(view);
  const { controls, triggers, lines } = read(view);
  const drawn: Drawn[] = cells.map((cell) => {
    const found = view.getByTestId(cell.id);
    const box = boxOf(found);
    return {
      ...cell,
      box,
      text: found.text,
      unbound: view.getByTestId(`${cell.id}/unbound`).text,
      controls: controls.filter((control) => inside(box, boxOf(control))),
    };
  });
  return { view, drawn, triggers, lines };
}

/** Why a label of a taller control is not in its middle; `null` when it is. */
function offCentre(
  control: TestHandle,
  lines: readonly string[],
  triggers: ReadonlySet<string | null>,
): string | null {
  const box = boxOf(control);
  const name = control.name ?? "";
  if (box.height < 2 || name === "") return null;
  const slice = lines.slice(box.row, box.row + box.height).map((line) =>
    Array.from(line)
      .slice(box.column, box.column + box.width)
      .join(""),
  );
  const at = slice.findIndex((line) => line.includes(name));
  // Named by aria-label: the name is not what is drawn.
  if (at < 0) return null;
  const above = at;
  const below = box.height - 1 - at;
  const left = slice[at]?.indexOf(name) ?? 0;
  const right = box.width - left - name.length;
  if (Math.abs(above - below) > 1)
    return `${name}: ${String(above)} rows above, ${String(below)} below`;
  // A mark before the label (a chevron, a spinner) makes the two one group, not a centred word.
  if (slice[at]?.slice(0, left).replace(LINES, "").trim() !== "") return null;
  // The title of an open section stands at its start.
  if (control.role === "button" && !triggers.has(control.nodeId) && Math.abs(left - right) > 1)
    return `${name}: ${String(left)} columns left, ${String(right)} right`;
  return null;
}

/**
 * The label a control shows when it stops in the middle of its name, or at an ellipsis. A name from
 * `aria-label` says more than the label, so a whole word of it counts as a whole label.
 */
function cut(control: TestHandle, lines: readonly string[]): string | null {
  if (!LABELLED.some((role) => role === control.role)) return null;
  const box = boxOf(control);
  const words = (control.name ?? "").split(/\s+/u);
  const name = words.join("");
  const shown = lines
    .slice(box.row, box.row + box.height)
    .map((line) =>
      Array.from(line)
        .slice(box.column, box.column + box.width)
        .join("")
        .replace(LINES, " "),
    )
    .join("")
    .replace(/\s+/gu, "");
  const ellipsis = shown.indexOf("…");
  const shortened = ellipsis > 0 && name.startsWith(shown.slice(0, ellipsis));
  const stopped =
    shown.length > 1 &&
    name.startsWith(shown) &&
    !words.some((_word, at) => words.slice(0, at + 1).join("") === shown);
  return shortened || stopped
    ? `${control.role ?? ""} "${control.name ?? ""}" shows "${shown}"`
    : null;
}

/** Cut labels, labels off their middle and controls painted over each other. */
function misplaced(
  controls: readonly TestHandle[],
  lines: readonly string[],
  triggers: ReadonlySet<string | null>,
): string[] {
  return controls.flatMap((control, at) => [
    ...[cut(control, lines), offCentre(control, lines, triggers)].filter((fault) => fault !== null),
    ...controls
      .slice(at + 1)
      .filter((other) => overlaps(boxOf(control), boxOf(other)))
      .map((other) => `${control.name ?? ""} covers ${other.name ?? ""}`),
  ]);
}

/** The controls on screen and the frame they are read from. */
function read(view: RenderResult) {
  return {
    controls: CONTROLS.flatMap((role) => view.queryAllByRole(role)).filter(
      (control) => control.bounds !== null,
    ),
    triggers: new Set(
      view.queryAllByRole("button", { expanded: true }).map((button) => button.nodeId),
    ),
    lines: view.frame().split("\n"),
  };
}

const pages = COMPONENT_DOCS.flatMap((doc) =>
  doc.axes === undefined ? [] : [[doc.name, doc.axes] as const],
);

describe.each(pages)("%s", (_name, axes) => {
  it.each(axes.sizes.map((size) => [size.label, size] as const))(
    "%s: cuts and covers nothing, and centres its labels",
    async (_label, size) => {
      const { drawn, lines, triggers } = await draw(axes, size);
      const faults = drawn.flatMap((cell) => [
        ...lost(cell.text, cell.unbound).map((word) => `${cell.id}: "${word}" is not shown`),
        ...misplaced(cell.controls, lines, triggers).map((fault) => `${cell.id}: ${fault}`),
      ]);
      expect(faults).toEqual([]);
    },
  );

  it("keeps every control's height in every state", async () => {
    const changed: string[] = [];
    for (const size of axes.sizes) {
      const { drawn, view } = await draw(axes, size);
      const heights = (cell: Drawn): string[] =>
        cell.controls.map((control) => `${control.role ?? ""}:${String(boxOf(control).height)}`);
      const rest = new Map(
        drawn.filter((cell) => cell.state.kind === "rest").map((cell) => [cell.row, heights(cell)]),
      );
      // A state may take a control away, as read-only does a token's remove button; none may
      // change a height.
      for (const cell of drawn) {
        const expected = rest.get(cell.row);
        if (expected !== undefined && heights(cell).some((height) => !expected.includes(height)))
          changed.push(
            `${size.id} ${cell.id}: ${heights(cell).join(" ")} instead of ${expected.join(" ")}`,
          );
      }
      await view.unmount();
    }
    expect(changed).toEqual([]);
  });
});

/**
 * Specimens that are more than controls: rows of a table, the panel under a tab list, several
 * lines of text, a box that grows with its tokens. Their controls are still checked above.
 */
const GROWS = ["Table", "Tabs", "TextArea", "TokenField"];
const sized = pages.filter(
  ([name, axes]) => !GROWS.includes(name) && axes.sizes.some((size) => size.id === "small"),
);

describe("one height per size name", () => {
  it.each(sized)("%s is built from controls of that height", async (_name, axes) => {
    const units: Record<string, string> = {};
    for (const size of axes.sizes) {
      const { drawn, view } = await draw(axes, size);
      const unit = HEIGHT[size.id] ?? 0;
      units[size.id] = drawn
        // A column of controls has space between them, so it is not a whole number of them.
        .filter((cell) => cell.state.kind === "rest" && cell.row !== "vertical")
        .map((cell) => `${cell.row}=${String(cell.box.height / unit)}`)
        .join(" ");
      await view.unmount();
    }
    // Each row is the same whole number of controls high at every size.
    const counts = Object.values(units);
    expect(counts, JSON.stringify(units)).toEqual(counts.map(() => counts[0]));
    expect(counts[0]).toMatch(/^([^=]+=[1-9]\d*( |$))+$/u);
  });
});

describe.each([40, 80, 150])("every page at %i columns", (columns) => {
  it.each(ENTRIES.map((entry) => [entry.name, entry.slug] as const))(
    "%s: cuts and covers no control, and centres its labels",
    async (_name, slug) => {
      const view = await render(<Showcase renderer="cell" initialSlug={slug} />, {
        columns,
        // Tall enough that no control is half scrolled out of the page.
        rows: 400,
        tailwind: { theme: componentThemeCss() },
      });
      mounted.push(view);
      const { controls, triggers, lines } = read(view);
      expect(misplaced(controls, lines, triggers)).toEqual([]);
    },
  );
});
