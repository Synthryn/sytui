import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { lowerSemanticTreeWithMetadata } from "@sytui/jsx";
import type { SceneSnapshot } from "@sytui/spec";
import { Button, Column, createRoot, useAction, type ReactRoot } from "@sytui/react";

function project(root: ReactRoot): SceneSnapshot {
  const result = lowerSemanticTreeWithMetadata(root.snapshot.element, {
    baseRevision: null,
    focusedNodeId: 1n,
    revision: root.snapshot.revision,
    sessionGeneration: 1n,
    viewport: { columns: 80, rows: 24 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value.scene;
}

const ENTER = { kind: "keyboard", key: "Enter" } as const;

function Row({ id, onOpen }: { readonly id: bigint; readonly onOpen: () => void }) {
  useAction(`row.${String(id)}.open`, onOpen);
  return <Button id={id} commandId={`row.${String(id)}.open`} label={`open ${String(id)}`} />;
}

describe("useAction", () => {
  it("answers dispatches from the commit that mounts the component and refuses them after it unmounts", async () => {
    const root = createRoot();
    const opened = vi.fn<(id: bigint) => void>();
    const render = (ids: readonly bigint[]): void =>
      root.render(
        <Column>
          {ids.map((id) => (
            <Row key={id} id={id} onOpen={() => opened(id)} />
          ))}
        </Column>,
      );
    try {
      render([1n, 2n]);
      const both = project(root);
      await expect(root.actionRegistry.dispatch(both, "1", ENTER)).resolves.toMatchObject({
        ok: true,
      });
      render([2n]);
      // The scene still shows row 1, but its owner is gone: refused, not run.
      await expect(root.actionRegistry.dispatch(both, "1", ENTER)).resolves.toMatchObject({
        ok: false,
      });
      await expect(root.actionRegistry.dispatch(both, "2", ENTER)).resolves.toMatchObject({
        ok: true,
      });
      expect(opened.mock.calls).toEqual([[1n], [2n]]);
    } finally {
      root.unmount();
    }
  });

  it("runs the latest handler without re-registering when it changes", async () => {
    const root = createRoot();
    const seen: string[] = [];
    function Counter() {
      const [count, setCount] = useState(0);
      useAction("count.bump", () => {
        seen.push(`count ${String(count)}`);
        setCount(count + 1);
      });
      return <Button id={1n} commandId="count.bump" label={`count ${String(count)}`} />;
    }
    try {
      root.render(<Counter />);
      const scene = project(root);
      await root.actionRegistry.dispatch(scene, "1", ENTER);
      await root.actionRegistry.dispatch(scene, "1", ENTER);
      expect(seen).toEqual(["count 0", "count 1"]);
    } finally {
      root.unmount();
    }
  });

  it("is retired with the root", async () => {
    const root = createRoot();
    const opened = vi.fn<() => void>();
    root.render(<Row id={1n} onOpen={opened} />);
    const scene = project(root);
    const registry = root.actionRegistry;
    root.unmount();
    await expect(registry.dispatch(scene, "1", ENTER)).resolves.toMatchObject({ ok: false });
    expect(opened).not.toHaveBeenCalled();
  });
});
