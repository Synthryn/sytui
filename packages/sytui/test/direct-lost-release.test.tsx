import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button, Dialog, DialogTrigger, Popover } from "../src/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

/** A mouse report of button `code` at a cell; `end` is `M` for a press or a move and `m` for a release. */
const mouse = (code: number, at: { column: number; row: number }, end: "M" | "m"): string =>
  `\u001b[<${String(code)};${String(at.column + 1)};${String(at.row + 1)}${end}`;
const PRIMARY = 0;
const MIDDLE = 1;
const SECONDARY = 2;
const NO_BUTTON = 35;

function cell(view: RenderResult, text: string): { column: number; row: number } {
  const { column, row } = view.getByText(text);
  if (column === null || row === null) throw new Error(`${text} is not on the screen`);
  return { column, row };
}

describe("a press whose release the terminal lost", () => {
  let view: RenderResult;
  afterEach(() => view.unmount());

  it.each([
    ["a move that holds no button", [NO_BUTTON]],
    ["nothing", []],
  ])("closes a popover and, after %s, leaves the next click alone", async (_, between) => {
    let presses = 0;
    const App = () => {
      const [isOpen, setOpen] = useState(true);
      return (
        <div>
          <Button onPress={() => (presses += 1)}>save</Button>
          <DialogTrigger isOpen={isOpen} onOpenChange={setOpen}>
            <Button>more</Button>
            <Popover>
              <Dialog aria-label="More">details</Dialog>
            </Popover>
          </DialogTrigger>
        </div>
      );
    };
    view = await render(<App />, { columns: 40, rows: 16 });
    expect(view.frame()).toContain("details");
    const save = cell(view, "save");
    await view.user.feed(mouse(PRIMARY, save, "M"));
    expect(view.frame()).not.toContain("details");
    for (const move of between) await view.user.feed(mouse(move, save, "M"));
    await view.user.feed(mouse(PRIMARY, save, "M"));
    await view.user.feed(mouse(PRIMARY, save, "m"));
    expect(presses).toBe(1);
  });

  it("is over once the terminal changes its size: the next click of another button counts", async () => {
    let clicks = 0;
    view = await render(<div onClick={() => (clicks += 1)}>save</div>, { columns: 40, rows: 8 });
    await view.user.feed(mouse(SECONDARY, cell(view, "save"), "M"));
    await view.user.resize(42, 8);
    await view.user.feed(mouse(PRIMARY, cell(view, "save"), "M"));
    await view.user.feed(mouse(PRIMARY, cell(view, "save"), "m"));
    expect(clicks).toBe(1);
  });

  it("makes no click of a middle press the resize cancelled", async () => {
    let clicks = 0;
    view = await render(<div onAuxClick={() => (clicks += 1)}>save</div>, { columns: 40, rows: 8 });
    await view.user.feed(mouse(MIDDLE, cell(view, "save"), "M"));
    await view.user.resize(42, 8);
    await view.user.feed(mouse(MIDDLE, cell(view, "save"), "m"));
    expect(clicks).toBe(0);
  });
});
