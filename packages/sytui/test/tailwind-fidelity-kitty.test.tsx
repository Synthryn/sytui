// The Kitty route's structured result for the twenty most used classes (fixtures/tailwind-probe/
// fidelity.ts): the cell grid and the image placements a Kitty terminal would show, never a
// picture. The probe scene of each class is compared with its contrasting control.
import { describe, expect, it } from "vitest";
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
    expect(PIXEL_DRAWN.toSorted()).toEqual(["ring-2", "rounded", "rounded-full", "shadow-lg"]);
  });

  it.skipIf(skip)(
    "differs from the control, keeps every placement on screen and grades Kitty from its image placements",
    async () => {
      const terminal = await openKittyTerminal();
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
      const found: Record<string, { differs: boolean; outside: number; images: number }> = {};
      try {
        for (const row of rows) {
          const candidate = await observe(row, row.className);
          const control = await observe(row, recipe(row).control);
          found[row.className] = {
            differs: candidate.shape !== control.shape,
            outside: candidate.summary.images.filter(offScreen).length,
            images: candidate.summary.images.length,
          };
        }
      } finally {
        await terminal.close();
      }
      const entries = Object.entries(found);
      expect(entries.filter(([, result]) => !result.differs).map(([name]) => name)).toEqual([]);
      expect(entries.filter(([, result]) => result.outside > 0).map(([name]) => name)).toEqual([]);
      expect(entries.filter(missingPixels).map(([name]) => name)).toEqual([]);
      expect(entries.filter(strayPixels).map(([name]) => name)).toEqual([]);
    },
    180_000,
  );
});
