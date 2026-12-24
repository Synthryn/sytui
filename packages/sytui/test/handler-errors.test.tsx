import { createElement as h, useState, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { ErrorBoundary } from "../src/components/index.ts";
import { render } from "../src/testing.ts";

function fail(): void {
  throw new Error("sync boom");
}

async function failLater(): Promise<void> {
  await Promise.resolve();
  throw new Error("async boom");
}

/** Fails until the boundary is given another item. */
function Broken({ id }: { readonly id: number }): ReactNode {
  const failures = new Map([[0, new Error("child boom")]]);
  const failure = failures.get(id);
  return failure === undefined ? h("span", null, `item ${String(id)}`) : thrown(failure);
}

function thrown(failure: Error): never {
  throw failure;
}

function CounterApp(): ReactNode {
  const [count, setCount] = useState(0);
  return h(
    "view",
    { className: "flex flex-col" },
    h("button", { onClick: fail }, "Fail"),
    h("button", { onClick: failLater }, "Later"),
    h("button", { onClick: () => setCount(count + 1) }, `Count ${String(count)}`),
  );
}

function ItemApp(): ReactNode {
  const [id, setId] = useState(0);
  return h(
    "view",
    { className: "flex flex-col" },
    h("button", { onClick: () => setId(1) }, "Next"),
    h(ErrorBoundary, { resetKeys: [id] }, h(Broken, { id })),
  );
}

describe("errors thrown by event handlers", () => {
  it("reports each once and leaves the app usable", async () => {
    const errors: unknown[] = [];
    const view = await render(h(CounterApp), {
      columns: 30,
      rows: 6,
      onError: (error) => errors.push(error),
    });
    await view.user.press(view.getByRole("button", { name: "Fail" }));
    await view.user.press(view.getByRole("button", { name: "Later" }));
    await view.user.press(view.getByRole("button", { name: "Count 0" }));
    expect(errors).toEqual([
      expect.objectContaining({ message: "sync boom" }),
      expect.objectContaining({ message: "async boom" }),
    ]);
    expect(view.frame()).toContain("Count 1");
    await view.unmount();
  });
});

describe("ErrorBoundary", () => {
  it("shows the failure in place of its subtree and tries again when a reset key changes", async () => {
    const view = await render(h(ItemApp), { columns: 40, rows: 10 });
    expect(view.frame()).toContain("child boom");
    await view.user.press(view.getByRole("button", { name: "Next" }));
    expect(view.frame()).toContain("item 1");
    expect(view.frame()).not.toContain("child boom");
    await view.unmount();
  });
});
