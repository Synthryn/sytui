import { useState, type ReactElement } from "react";
import { expect, it, vi } from "vitest";
import type { UIActionContext } from "../../src/jsx/index.ts";
import { createDirectEnvironment } from "../../src/react/direct/environment.ts";
import { useAction, useFocusRequest, useRenderContext } from "../../src/react/index.ts";
import { createHarness } from "./direct-helpers.ts";

const context = (commandId: string): UIActionContext => ({
  nodeId: "1",
  actionId: "1",
  commandId,
  inputRoute: "programmatic",
});

function mount() {
  const environment = createDirectEnvironment();
  const harness = createHarness();
  environment.attach(harness.root);
  const render = (element: ReactElement): void => {
    environment.flushSync(() => harness.root.render(environment.wrap(element)));
  };
  return { environment, harness, render };
}

function Row({ id, onOpen }: { readonly id: number; readonly onOpen: () => void }): ReactElement {
  useAction(`row.${String(id)}.open`, onOpen);
  return <span>{`open ${String(id)}`}</span>;
}

it("useAction answers from the commit that mounts the component and refuses after it unmounts", async () => {
  const { environment, harness, render } = mount();
  const opened = vi.fn<(id: number) => void>();
  const rows = (ids: readonly number[]): ReactElement => (
    <div>
      {ids.map((id) => (
        <Row key={id} id={id} onOpen={() => opened(id)} />
      ))}
    </div>
  );
  try {
    render(rows([1, 2]));
    const first = environment.actionRegistry.getHandler("row.1.open");
    expect(first).toBeInstanceOf(Function);
    await first?.(context("row.1.open"));
    render(rows([2]));
    // A frame that still showed row 1 can route to it: the owner is gone, so it is refused.
    expect(environment.actionRegistry.getHandler("row.1.open")).toBeUndefined();
    await expect(first?.(context("row.1.open"))).rejects.toThrow(/no longer mounted/u);
    await environment.actionRegistry.getHandler("row.2.open")?.(context("row.2.open"));
    expect(opened.mock.calls).toEqual([[1], [2]]);
    expect(harness.errors).toEqual([]);
  } finally {
    harness.root.unmount();
    environment.dispose();
  }
});

it("useAction runs the latest handler without re-registering when it changes", async () => {
  const { environment, harness, render } = mount();
  const seen: string[] = [];
  function Counter(): ReactElement {
    const [count, setCount] = useState(0);
    useAction("count.bump", () => {
      seen.push(`count ${String(count)}`);
      setCount(count + 1);
    });
    return <span>{`count ${String(count)}`}</span>;
  }
  try {
    render(<Counter />);
    const handler = environment.actionRegistry.getHandler("count.bump");
    await handler?.(context("count.bump"));
    await handler?.(context("count.bump"));
    expect(seen).toEqual(["count 0", "count 1"]);
    expect(environment.actionRegistry.getHandler("count.bump")).toBe(handler);
  } finally {
    harness.root.unmount();
    environment.dispose();
  }
});

it("useAction is retired with the environment", () => {
  const { environment, harness, render } = mount();
  render(<Row id={1} onOpen={() => undefined} />);
  expect(environment.actionRegistry.getHandler("row.1.open")).toBeInstanceOf(Function);
  harness.root.unmount();
  environment.dispose();
  expect(environment.actionRegistry.getHandler("row.1.open")).toBeUndefined();
});

it("useFocusRequest forwards to the host and refuses when the host does not accept requests", () => {
  const { environment, harness, render } = mount();
  const requested: (bigint | string)[] = [];
  let request: ((nodeId: bigint | string) => void) | undefined;
  function Probe(): ReactElement {
    request = useFocusRequest();
    useRenderContext();
    return <span>probe</span>;
  }
  try {
    render(<Probe />);
    expect(() => request?.(3n)).toThrow(/does not accept focus requests/u);
    environment.store.update({
      viewport: { columns: 80, rows: 24 },
      requestFocus: (target: bigint | string) => requested.push(target),
    });
    harness.root.flush();
    request?.(3n);
    // A string is an element id or a decimal node id; the host resolves it.
    request?.("2");
    expect(requested).toEqual([3n, "2"]);
  } finally {
    harness.root.unmount();
    environment.dispose();
  }
});
