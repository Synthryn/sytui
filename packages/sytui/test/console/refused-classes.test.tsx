import { afterEach, describe, expect, it } from "vitest";
import { cn } from "../../src/index.ts";
import { defaultTailwindCompiler } from "../../src/tailwind/default-compiler.ts";
import { closeApps, open } from "./page-app.tsx";

describe("the classes an element was refused", () => {
  afterEach(closeApps);

  it("are told apart, without compiling anything new", async () => {
    const classes = cn("w-20 flexx", "starting:opacity-0 w-24");
    const { list, view } = await open(<div data-testid="one" className={classes} />);
    const { stats } = await defaultTailwindCompiler();
    const before = { ...stats };
    const ids = list({ testId: "one" }).map(({ id }) => BigInt(id));
    const { direct } = view();

    expect(ids.flatMap((id) => direct.refusedClasses(id))).toEqual([
      { name: "flexx", reason: "unknown" },
      { name: "starting:opacity-0", reason: "unsupported" },
    ]);
    expect(stats).toEqual(before);
  });

  it("leave out a class that applies in part and one that only changes nothing", async () => {
    const classes = "[&,&::marker]:underline slashed-zero tabular-nums";
    const { list, view } = await open(<div data-testid="one" className={classes} />);
    const { unsupported } = (await defaultTailwindCompiler()).compileClasses(classes);
    const ids = list({ testId: "one" }).map(({ id }) => BigInt(id));

    expect(unsupported.map(({ candidate }) => candidate)).toEqual([
      "[&,&::marker]:underline",
      "slashed-zero",
    ]);
    expect(ids.map((id) => view().direct.refusedClasses(id))).toEqual([[]]);
  });

  it("are none for an element without classes and for one that is gone", async () => {
    const { list, view } = await open(<div data-testid="bare">text</div>);
    const ids = list({ testId: "bare" }).map(({ id }) => BigInt(id));
    const { direct } = view();

    expect(ids.map((id) => direct.refusedClasses(id))).toEqual([[]]);
    expect(direct.refusedClasses(999_999n)).toEqual([]);
  });
});
