import { Component, createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { createDirectRoot } from "../src/react/index.ts";

const LONG = "x".repeat(65_537);

class Boundary extends Component<{ readonly children: ReactNode }, { error: string | null }> {
  override state: { error: string | null } = { error: null };
  static getDerivedStateFromError(error: Error): { error: string } {
    return { error: error.message };
  }
  override render(): ReactNode {
    return this.state.error === null
      ? this.props.children
      : createElement("text", null, `notice: ${this.state.error}`);
  }
}

function render(element: ReactNode): { readonly errors: unknown[]; readonly text: string } {
  let node = 1n;
  const errors: unknown[] = [];
  const root = createDirectRoot({
    nodeAllocator: { next: () => ({ session: 1n, node: node++, generation: 1n }) },
    transactionAllocator: { allocate: () => node++ },
    onError: (error) => {
      errors.push(error);
    },
  });
  let text = "";
  try {
    root.render(element);
    text = JSON.stringify(root.take(), (_key, value: unknown) =>
      typeof value === "bigint" ? String(value) : value,
    );
  } catch (error) {
    errors.push(error);
  }
  return { errors, text };
}

describe("a text over the byte limit", () => {
  const message = "one text element holds at most 65536 bytes, this one has 65537";

  it("is caught by an error boundary, which draws its fallback", () => {
    const { text } = render(createElement(Boundary, null, createElement("text", null, LONG)));
    expect(text).toContain(`notice: ${message}`);
  });

  it("names the limit where no boundary catches it", () => {
    const { errors } = render(createElement("text", null, LONG));
    expect(errors.map(String).join("\n")).toContain(message);
  });
});
