import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { createDirectRoot } from "../src/react/index.ts";

const LONG = "x".repeat(65_537);

function render(element: ReactNode): { readonly cut: string[]; readonly text: string } {
  let node = 1n;
  const cut: string[] = [];
  const root = createDirectRoot({
    nodeAllocator: { next: () => ({ session: 1n, node: node++, generation: 1n }) },
    transactionAllocator: { allocate: () => node++ },
    onTextCut: (message) => cut.push(message),
  });
  root.render(element);
  const text = JSON.stringify(root.take(), (_key, value: unknown) =>
    typeof value === "bigint" ? String(value) : value,
  );
  return { cut, text };
}

describe("a text over the byte limit", () => {
  it("is replaced by a notice that names the limit, and the rest still draws", () => {
    const message = "one text element holds at most 65536 bytes, this one has 65537";
    const { cut, text } = render(
      createElement(
        "view",
        null,
        createElement("text", null, LONG),
        createElement("text", null, "kept"),
      ),
    );
    expect(text).toContain(`[text not shown: ${message}; split it]`);
    expect(text).toContain("kept");
    expect(text).not.toContain(LONG);
    expect(cut).toEqual([`${message}; split it`]);
  });
});
