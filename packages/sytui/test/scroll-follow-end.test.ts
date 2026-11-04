import { describe, expect, it } from "vitest";
import { testRender } from "@sytui/testing";
import { ScrollArea, Text } from "sytui/ui";
import { createTestFrameSource } from "./support/frame-producer.ts";

// An area that fits its content is "at its end"; growth then follows the end unless the
// author opts in (chat/log); documents and forms keep offsetRow by default.
async function firstVisibleRowAfterGrowth(followEnd: boolean | undefined): Promise<string> {
  let rows = 2;
  const source = createTestFrameSource({
    initialState: null,
    render: () =>
      ScrollArea({
        id: "41",
        label: "form",
        ...(followEnd === undefined ? {} : { followEnd }),
        style: { layout: { height: { kind: "cells", value: 3 } } },
        children: Array.from({ length: rows }, (_, index) => Text({ text: `row ${index}` })),
      }),
  });
  const renderer = testRender(source, { viewport: { columns: 20, rows: 3 } });
  try {
    expect((await renderer.user.idle()).ok).toBe(true);
    rows = 6;
    source.invalidate();
    expect((await renderer.user.idle()).ok).toBe(true);
    return renderer.screen.captureText().split("\n")[0]?.trim() ?? "";
  } finally {
    expect(renderer.dispose().ok).toBe(true);
    source.dispose();
  }
}

describe("ScrollArea followEnd", () => {
  it("keeps offsetRow 0 as a document fills by default", async () => {
    expect(await firstVisibleRowAfterGrowth(undefined)).toBe("row 0");
  });

  it("follows the end of grown content when a chat or log view opts in", async () => {
    expect(await firstVisibleRowAfterGrowth(true)).toBe("row 3");
  });

  it("holds the authored offset when followEnd is false", async () => {
    expect(await firstVisibleRowAfterGrowth(false)).toBe("row 0");
  });
});
