// Grades the cell grid and image placements a Kitty terminal would show, each class against a
// contrasting control.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fidelity } from "./fixtures/tailwind-probe/fidelity.ts";
import { inventory } from "./fixtures/tailwind-probe/inventory.ts";
import {
  kittyTerminalSkip,
  openKittyTerminal,
  type KittyPlacement,
} from "./fixtures/tailwind-probe/kitty-terminal.mjs";
import { recipe } from "./fixtures/tailwind-probe/recipes.ts";

const COLUMNS = 80;
const ROWS = 24;
// The table grades Kitty better than the cell route exactly where the pixel route draws the class as
// image placements; a Kitty row graded approximate is a cell stand-in and must place no image.
const PIXEL_DRAWN = fidelity
  .filter((row) => row.cell === "approximate" && row.kitty === "exact")
  .map((row) => row.className);
const CELL_DRAWN = fidelity
  .filter((row) => row.kitty === "approximate")
  .map((row) => row.className);
const skip = process.platform === "win32" || (await kittyTerminalSkip()) !== false;
const rows = inventory.filter((row) =>
  fidelity.some(({ className }) => className === row.className),
);

const offScreen = ({ row, col, c, r }: KittyPlacement): boolean =>
  row < 0 || col < 0 || row + r > ROWS || col + c > COLUMNS;
const missingPixels = ([name, result]: readonly [string, { images: number }]): boolean =>
  PIXEL_DRAWN.includes(name) && result.images === 0;
const strayPixels = ([name, result]: readonly [string, { images: number }]): boolean =>
  CELL_DRAWN.includes(name) && result.images > 0;

describe("Kitty route fidelity of the twenty most used classes", () => {
  it("finds every class of the fidelity table in the probe inventory", () => {
    expect(rows.map((row) => row.className).toSorted()).toEqual(
      fidelity.map((row) => row.className).toSorted(),
    );
    expect(PIXEL_DRAWN.toSorted()).toEqual([
      "border",
      "border-2",
      "ring-2",
      "rounded",
      "rounded-full",
      "shadow-lg",
    ]);
  });

  describe.skipIf(skip)("drawn in one Kitty terminal", () => {
    let terminal: Awaited<ReturnType<typeof openKittyTerminal>>;
    beforeAll(async () => {
      terminal = await openKittyTerminal();
    });
    afterAll(async () => {
      await terminal.close();
    });

    const observe = async (row: (typeof rows)[number], classes: string) => {
      await terminal.mount({
        row: row.id,
        classes,
        on: false,
        environment: null,
        columns: COLUMNS,
        rows: ROWS,
      });
      const evidence = terminal.evidence();
      await terminal.unmount();
      return evidence;
    };

    it.each(rows)(
      "$className differs from the control, keeps every placement on screen and grades Kitty from its image placements",
      async (row) => {
        const candidate = await observe(row, row.className);
        const control = await observe(row, recipe(row).control);
        const { images } = candidate.summary;
        const entry = [row.className, { images: images.length }] as const;
        expect(candidate.shape).not.toBe(control.shape);
        expect(images.filter(offScreen)).toEqual([]);
        expect(missingPixels(entry)).toBe(false);
        expect(strayPixels(entry)).toBe(false);
      },
    );
  });
});
