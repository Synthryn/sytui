import type { ReactElement } from "react";
import { describe, expect, it, onTestFinished } from "vitest";
import { render, type RenderResult } from "../src/testing.ts";

const COLUMNS = 30;
const ROWS = 8;
const CHANGES = 6;

interface Row {
  readonly id: number;
  readonly typed: string;
  readonly label: string;
}

interface Page {
  readonly rows: readonly Row[];
  readonly offset: number;
  readonly covered: boolean;
}

function random(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}

/** One change of a page in use: mostly typing and scrolling. */
function changed(page: Page, below: (limit: number) => number, id: number): Page {
  const at = below(page.rows.length);
  const roll = below(8);
  if (roll < 4) {
    const typed = "typed text".slice(0, below(10));
    return {
      ...page,
      rows: page.rows.map((row, index) => (index === at ? { ...row, typed } : row)),
    };
  }
  if (roll < 6) return { ...page, offset: below(5) };
  if (roll === 6) {
    return page.rows.length > 4
      ? { ...page, rows: page.rows.toSpliced(at, 1) }
      : { ...page, rows: [...page.rows, { id, typed: "", label: `new${id}` }] };
  }
  return { ...page, covered: !page.covered };
}

/**
 * Every box tells `seen` when the pointer moves over it. The list mounts at row `mountedAt`. Plain
 * elements: a component that shows the pointer over it makes the host build all regions again, which
 * hides a wrong one from every later question.
 */
function view(page: Page, seen: (name: string) => void, mountedAt = 0): ReactElement {
  const offset = { offsetRow: mountedAt };
  const on = (name: string) => ({ onPointerMove: () => seen(name) });
  return (
    <div className="relative flex h-full w-full flex-col">
      <div
        className="h-24 flex-none overflow-y-auto"
        data-testid="list"
        {...offset}
        {...on("list")}
      >
        {page.rows.map((row) => (
          <div key={row.id} className="flex flex-none flex-row" {...on(`row ${row.id}`)}>
            <div {...on(`field ${row.id}`)}>
              <input aria-label={`field ${row.id}`} className="h-3 w-12 border" value={row.typed} />
            </div>
            <div {...on(`button ${row.id}`)}>
              <button hitSlop={48}>{row.label}</button>
            </div>
          </div>
        ))}
      </div>
      {page.covered && (
        <div className="absolute left-3 top-2 h-2 w-8" {...on("cover")}>
          cover
        </div>
      )}
    </div>
  );
}

async function scrollTo(shown: RenderResult, row: number): Promise<void> {
  const list = shown.getByTestId("list");
  await shown.user.scroll(list, -40);
  if (row > 0) await shown.user.scroll(list, row);
}

/** What the pointer reports over each cell of the screen. */
async function answers(shown: RenderResult, seen: string[]): Promise<readonly string[]> {
  const cells: string[] = [];
  for (let row = 0; row < ROWS; row += 1) {
    for (let column = 0; column < COLUMNS; column += 1) {
      seen.length = 0;
      await shown.user.pointer({ column, row, action: "move" });
      cells.push(`${column},${row}: ${seen.join(" > ")}`);
    }
  }
  return cells;
}

describe("hit regions of a page that changed a little", () => {
  it.each([1, 2, 3, 4])("answer every cell like the page mounted afresh, seed %i", async (seed) => {
    const below = random(seed);
    let page: Page = {
      rows: [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, typed: "", label: `go${id}` })),
      offset: 0,
      covered: false,
    };
    const seen: string[] = [];
    const note = (name: string): void => void seen.push(name);
    const used = await render(view(page, note), { columns: COLUMNS, rows: ROWS });
    onTestFinished(() => used.unmount());
    for (let change = 1; change <= CHANGES; change += 1) {
      page = changed(changed(page, below, change * 100), below, change * 100 + 1);
      await used.rerender(view(page, note));
      await scrollTo(used, page.offset);
    }
    // Mounted where it is looked at: scrolling there would change its regions the way under test.
    const afresh = await render(view(page, note, page.offset), { columns: COLUMNS, rows: ROWS });
    onTestFinished(() => afresh.unmount());

    expect(used.frame()).toBe(afresh.frame());
    const expected = await answers(afresh, seen);
    expect(await answers(used, seen)).toEqual(expected);
    expect(expected.some((cell) => cell.includes("button"))).toBe(true);
  });
});
