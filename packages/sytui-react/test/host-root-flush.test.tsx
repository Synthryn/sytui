import { useEffect, useState, type ReactElement } from "react";
import { expect, it } from "vitest";
import { createReactHostRoot } from "../src/renderer.ts";

/** A frame-gated host: React work waits for `flush()`, as it does inside a host frame. */
function gatedRoot() {
  const gate = { frameRequests: 0, active: true };
  const root = createReactHostRoot(
    () => undefined,
    (error) => {
      throw error;
    },
    {
      active: () => gate.active,
      requestFrame: () => {
        gate.frameRequests += 1;
      },
    },
  );
  return { root, gate };
}

function renderedText(root: ReturnType<typeof createReactHostRoot>): string {
  return JSON.stringify(root.toElement(() => ""));
}

/** Counts up to `target` one effect-driven state change per commit. */
function Counter({ target }: { target: number }): ReactElement {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (count < target) setCount(count + 1);
  }, [count, target]);
  return <text>{`count-${count}`}</text>;
}

it("renders state set by an effect after commit in the next frame without a nudge", () => {
  const { root } = gatedRoot();
  root.render(<Counter target={1} />);
  root.flush();
  expect(renderedText(root)).toContain("count-1");
});

it("drains work that each flush pass schedules until React is idle", () => {
  const { root } = gatedRoot();
  root.render(<Counter target={4} />);
  root.flush();
  expect(renderedText(root)).toContain("count-4");
});

it("leaves no stale task behind, so a later update still asks the host for a frame", () => {
  const { root, gate } = gatedRoot();
  const probe = { bump: (): void => undefined };
  function Settling(): ReactElement {
    const [value, setValue] = useState(0);
    useEffect(() => {
      probe.bump = () => setValue((current) => current + 100);
      // Raised from the passive-effects pass that trails the commit.
      setValue((current) => current + 1);
    }, []);
    return <text>{`value-${value}`}</text>;
  }
  root.render(<Settling />);
  const before = gate.frameRequests;
  probe.bump();
  expect(gate.frameRequests).toBeGreaterThan(before);
  root.flush();
  expect(renderedText(root)).toContain("value-101");
});
