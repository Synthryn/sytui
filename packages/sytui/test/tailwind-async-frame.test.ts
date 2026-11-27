import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { createClassPolicy } from "../src/react/index.ts";
import { createTailwindCompiler } from "../src/tailwind/compiler.ts";
import { decodeProgramRecord, encodeProgramRecord } from "../src/tailwind/contract.ts";
import { compileTailwindSnapshot } from "../src/tailwind/snapshot-compile.ts";
import { withComponentTheme } from "../src/tailwind/default-compiler.ts";
import { createHarness, decode } from "./react/direct-helpers.ts";

/** The class names of the programs a commit registers. */
function registered(commit: Parameters<typeof decode>[0]): string[] {
  return decode(commit).flatMap((op) =>
    op.kind === "register-programs" ? op.programs.map((p) => decodeProgramRecord(p).candidate) : [],
  );
}

describe("a class the snapshot lacks, through the direct root", () => {
  it("draws the first frame without it, then repaints the node with its program", async () => {
    const snapshot = await compileTailwindSnapshot({}, ["p-2"]);
    const compiler = await createTailwindCompiler({ ...withComponentTheme(), snapshot });
    let frames = 0;
    const policy = createClassPolicy({
      compiler,
      encode: encodeProgramRecord,
      requestFrame: () => void (frames += 1),
    });
    const h = createHarness({ classPolicy: policy });
    h.root.render(createElement("div", { className: "p-2 mt-3" }, "text"));

    expect(registered(h.take())).toEqual(["p-2"]);
    expect(frames).toBe(0);

    await new Promise<void>((resolve) => {
      compiler.onChange(resolve);
    });
    expect(frames).toBe(1);
    expect(policy.dirty).toBe(true);

    const second = h.take();
    expect(registered(second)).toContain("mt-3");
    expect(decode(second).filter((op) => op.kind === "attach-programs")).toHaveLength(1);
    expect(h.errors).toEqual([]);
  });
});
