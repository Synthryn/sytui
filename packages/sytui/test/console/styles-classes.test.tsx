import { afterEach, describe, expect, it } from "vitest";
import type { ElementRecord } from "../../src/console/schema.ts";
import { cn } from "../../src/index.ts";
import { closeApps, open } from "./page-app.tsx";

/** Each class with what became of it: `name: state`, `name: lost to winner`, `name: rejected, reason`. */
const told = ([record]: readonly ElementRecord[]): readonly string[] =>
  (record?.classes ?? []).map(
    ({ name, state, to, reason }) =>
      `${name}: ${state}${to === null ? "" : ` to ${to}`}${reason === null ? "" : `, ${reason}`}`,
  );

const ONE = { testId: "one", styles: true } as const;

describe("what became of a class", () => {
  afterEach(closeApps);

  it.each([
    [
      "text-green-500 text-zinc-400",
      ["text-green-500: lost to text-zinc-400", "text-zinc-400: applies"],
    ],
    // The place in the sheet decides and the answer keeps the order of the element.
    [
      "text-zinc-400 text-green-500",
      ["text-zinc-400: applies", "text-green-500: lost to text-zinc-400"],
    ],
    ["font-bold font-normal", ["font-bold: lost to font-normal", "font-normal: applies"]],
    ["p-4 pl-8", ["p-4: applies", "pl-8: applies"]],
    ["p-4 px-2 py-2", ["p-4: lost", "px-2: applies", "py-2: applies"]],
    ["shadow-md ring-2", ["shadow-md: applies", "ring-2: applies"]],
    ["bg-blue-500! bg-red-500", ["bg-blue-500!: applies", "bg-red-500: lost to bg-blue-500!"]],
    ["bg-blue-500 sm:bg-red-500", ["bg-blue-500: applies", "sm:bg-red-500: off"]],
    [
      "bg-blue-500 max-sm:bg-red-500",
      ["bg-blue-500: lost to max-sm:bg-red-500", "max-sm:bg-red-500: applies"],
    ],
    // The engine refuses `inherit`: it lost to nothing.
    ["text-blue-500 text-inherit", ["text-blue-500: applies", "text-inherit: unknown"]],
    [
      "text-blue-500 text-[color:lab(50%_40_59)]!",
      ["text-blue-500: unknown", "text-[color:lab(50%_40_59)]!: unknown"],
    ],
    [
      "group w-4 no-such-class starting:opacity-0",
      [
        "group: applies",
        "w-4: applies",
        "no-such-class: rejected, unknown",
        "starting:opacity-0: rejected, unsupported",
      ],
    ],
    [
      cn("bg-red-500 w-20", "bg-blue-500"),
      ["bg-red-500: lost to bg-blue-500", "w-20: applies", "bg-blue-500: applies"],
    ],
  ])("is told for each of %s", async (classes, outcomes) => {
    const { list } = await open(
      <div data-testid="one" className={classes}>
        text
      </div>,
    );
    expect(told(list(ONE))).toEqual(outcomes);
    expect(list({ testId: "one" })[0]?.classes).toBeNull();
  });

  it("names `style` as the winner, and finds a class that styles what is inside", async () => {
    const { list } = await open(
      <div
        data-testid="one"
        className="space-y-4 bg-red-500"
        style={{ backgroundColor: "#00ff00" }}
      >
        <p>one</p>
        <p>two</p>
      </div>,
    );
    expect(told(list(ONE))).toEqual(["space-y-4: applies", "bg-red-500: lost to style"]);
  });

  it("counts no variable that nothing else reads", async () => {
    const { list } = await open(
      <div data-testid="one" className="font-bold" style={{ fontWeight: 400 }}>
        text
      </div>,
    );
    expect(told(list(ONE))).toEqual(["font-bold: lost to style"]);
  });

  it("follows the pointer", async () => {
    const { list, type } = await open(
      <button data-testid="one" className="h-4 w-16 bg-blue-500 hover:bg-red-500">
        text
      </button>,
    );
    expect(told(list(ONE)).slice(-2)).toEqual(["bg-blue-500: applies", "hover:bg-red-500: off"]);
    await type("\u001B[<35;2;1M");
    expect(told(list(ONE)).slice(-2)).toEqual([
      "bg-blue-500: lost to hover:bg-red-500",
      "hover:bg-red-500: applies",
    ]);
  });

  it("shows no password written into a class", async () => {
    const { list } = await open(
      <div>
        <input type="password" aria-label="Password" defaultValue="hunter22" />
        <p className="before:content-['hunter22'] w-4 w-[hunter22]">text</p>
      </div>,
    );
    const records = list({ text: "text", styles: true });
    expect(told(records)).toContain("w-4: unknown");
    expect(JSON.stringify(records)).not.toContain("hunter22");
  });
});
