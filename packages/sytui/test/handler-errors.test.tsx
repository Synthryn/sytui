import { createElement as h, useState, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import {
  Button,
  Disclosure,
  DisclosurePanel,
  ErrorBoundary,
  Menu,
  MenuItem,
  ToggleButton,
  useKeyboard,
} from "../src/components/index.ts";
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

/** A handler that rejects, typed the way callback props accept it. */
function rejecting(message: string): () => unknown {
  return async () => {
    await Promise.resolve();
    throw new Error(message);
  };
}

function KeyboardTarget(): ReactNode {
  const { keyboardProps } = useKeyboard({ onKeyDown: rejecting("key") });
  return h("button", { ...keyboardProps }, "Keys");
}

function ComponentApp(): ReactNode {
  const [count, setCount] = useState(0);
  return h(
    "view",
    { className: "flex flex-col" },
    h(Button, { onPress: rejecting("press") }, "Press"),
    h(ToggleButton, { onChange: rejecting("toggle") }, "Toggle"),
    h(
      Disclosure,
      { onExpandedChange: rejecting("expand") },
      h(Button, { slot: "trigger" }, "Expand"),
      h(DisclosurePanel, null, "Panel"),
    ),
    h(
      Menu,
      { "aria-label": "Actions", onAction: rejecting("menu") },
      h(MenuItem, { id: "one" }, "One"),
    ),
    h(
      Menu,
      { "aria-label": "Own" },
      h(MenuItem, { id: "two", onAction: rejecting("item") }, "Two"),
    ),
    h(KeyboardTarget),
    h(Button, { onPress: () => setCount(count + 1) }, `Count ${String(count)}`),
  );
}

function errorSaying(message: string): unknown {
  return expect.objectContaining({ message });
}

describe("promises rejected by component callbacks", () => {
  it("reports each once and leaves the app usable", async () => {
    const errors: unknown[] = [];
    const view = await render(h(ComponentApp), {
      columns: 40,
      rows: 20,
      onError: (error) => errors.push(error),
    });
    await view.user.press(view.getByRole("button", { name: "Press" }));
    await view.user.press(view.getByRole("button", { name: "Toggle" }));
    await view.user.press(view.getByRole("button", { name: "Expand" }));
    await view.user.press(view.getByRole("menuitem", { name: "One" }));
    await view.user.press(view.getByRole("menuitem", { name: "Two" }));
    expect(errors).toEqual(["press", "toggle", "expand", "menu", "item"].map(errorSaying));
    await view.user.press(view.getByRole("button", { name: "Keys" }));
    await view.user.keyboard("a");
    expect(errors.slice(5)).toContainEqual(errorSaying("key"));
    await view.user.press(view.getByRole("button", { name: "Count 0" }));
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
