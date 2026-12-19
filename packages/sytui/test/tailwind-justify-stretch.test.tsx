import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { render } from "../src/testing.ts";

async function row(container: string): Promise<string> {
  const view = await render(
    h(
      "view",
      { className: `w-20 h-1 ${container}` },
      h("text", null, "a"),
      h("text", null, "b"),
    ),
    { columns: 20, rows: 2 },
  );
  const first = view.frame().split("\n")[0] ?? "";
  await view.unmount();
  return first;
}

describe("justify-stretch", () => {
  it("packs flex items at the start, as in CSS", async () => {
    expect(await row("flex justify-stretch")).toBe(await row("flex justify-start"));
    expect((await row("flex justify-stretch")).trimEnd()).toBe("ab");
  });

  it("stretches the auto tracks of a grid", async () => {
    const stretched = await row("grid grid-cols-[auto_auto] justify-stretch");
    const packed = await row("grid grid-cols-[auto_auto] justify-start");
    expect(packed.trimEnd()).toBe("ab");
    expect(stretched.indexOf("b")).toBe(5);
  });
});
