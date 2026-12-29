import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { TextArea } from "../../src/index.ts";
import { render } from "../../src/testing.ts";

/** HTML's default `cols`, one column of padding and one of border on each side. */
const TWENTY_COLUMNS_AND_FRAME = 24;

/** The top border of a field with a long value inside a container of 30 columns. */
async function topBorder(container: string, className?: string): Promise<string> {
  const view = await render(
    h(
      "div",
      { className: `${container} w-[30ch]` },
      h(TextArea, {
        "aria-label": "Notes",
        defaultValue: "word ".repeat(40),
        ...(className === undefined ? {} : { className }),
      }),
    ),
    { columns: 80, rows: 10 },
  );
  const [top = ""] = view.frame().split("\n");
  await view.unmount();
  return top.trimEnd();
}

describe("the width of a TextArea", () => {
  it.each(["flex flex-row", "flex flex-col items-start"])(
    "does not follow its value in %s",
    async (container) => {
      expect(await topBorder(container)).toHaveLength(TWENTY_COLUMNS_AND_FRAME);
    },
  );

  it("is the container's where the container stretches it, or w-full asks", async () => {
    expect(await topBorder("flex flex-col")).toHaveLength(30);
    expect(await topBorder("flex flex-row", "w-full")).toHaveLength(30);
  });
});
