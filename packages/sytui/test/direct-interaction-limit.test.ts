import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { createDirectRoot } from "../src/react/index.ts";
import { createDirectInteractionGraph } from "../src/direct-interaction-graph.ts";

const LIMIT = 70000; // elements: 700 parents, each holding itself and 99 children

describe("an element tree larger than the interaction target limit", () => {
  it("names the element limit and the way out instead of a registry remedy", () => {
    let node = 1n;
    const errors: unknown[] = [];
    const root = createDirectRoot({
      nodeAllocator: { next: () => ({ session: 1n, node: node++, generation: 1n }) },
      transactionAllocator: { allocate: () => node++ },
      interactionGraph: createDirectInteractionGraph(),
      onError: (error) => {
        errors.push(error);
      },
    });
    // Parents of 100 children: one flat parent would hit the child-count limit first.
    const rows = Array.from({ length: LIMIT / 100 }, (_, index) =>
      createElement(
        "view",
        { key: index },
        Array.from({ length: 99 }, (_unused, child) => createElement("view", { key: child })),
      ),
    );
    try {
      root.render(createElement("view", null, rows));
      root.take();
    } catch (error) {
      errors.push(error);
    }
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);
    const message = String(errors[0]);
    expect(message).toContain("exceeds 65536 elements");
    expect(message).toMatch(/only the visible rows|window/u);
    expect(message).not.toContain("inactive target");
  });
});
