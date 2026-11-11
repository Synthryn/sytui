import { describe, expect, it } from "vitest";

import { createElement, jsx, Text, View } from "../../src/jsx/elements.ts";
import {
  IncrementalComponentReconciler,
  type ComponentErrorContext,
} from "../../src/jsx/reconciler.ts";
import type { UIElement } from "../../src/jsx/types.ts";

function text(value: string, key?: string): UIElement {
  return createElement("text", { text: value }, undefined, key);
}

function root(children: readonly UIElement[]): UIElement {
  return createElement("view", {}, children);
}

const BoundaryComponent = (props: Readonly<{ readonly value: string }>): UIElement =>
  View({ children: text(props.value) });

const FailingComponent = (_props: Readonly<object>): UIElement => {
  throw new Error("render failed");
};

describe("incremental component reconciliation", () => {
  it("commits canonical justify from a component renderer", () => {
    const reconciler = new IncrementalComponentReconciler();
    const result = reconciler.render(
      () =>
        View({ style: { layout: { justify: "center" } }, children: Text({ text: "centered" }) }),
      {},
    );

    expect(result.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "set-style",
          name: "justify",
          value: { kind: "text", value: "center" },
        }),
      ]),
    );
  });

  it("retains component lifecycle boundaries while keyed siblings reorder", () => {
    const lifecycle: string[] = [];
    const reconciler = new IncrementalComponentReconciler({
      lifecycle: {
        onMount: (event) => lifecycle.push(`mount:${event.identity}`),
        onUpdate: (event) => lifecycle.push(`update:${event.identity}`),
        onUnmount: (event) => lifecycle.push(`unmount:${event.identity}`),
        onReplace: (event) => lifecycle.push(`replace:${event.identity}`),
      },
    });
    const first = reconciler.reconcile(
      root([
        jsx(BoundaryComponent, { value: "A" }, "a"),
        jsx(BoundaryComponent, { value: "B" }, "b"),
      ]),
    );
    const a = first.handles.get("root/key:a");
    const b = first.handles.get("root/key:b");
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(lifecycle).toEqual(["mount:root/key:a", "mount:root/key:b"]);

    const second = reconciler.reconcile(
      root([
        jsx(BoundaryComponent, { value: "B" }, "b"),
        jsx(BoundaryComponent, { value: "A2" }, "a"),
      ]),
    );
    expect(second.handles.get("root/key:a")).toEqual(a);
    expect(second.handles.get("root/key:b")).toEqual(b);
    expect(lifecycle).toEqual([
      "mount:root/key:a",
      "mount:root/key:b",
      "update:root/key:b",
      "update:root/key:a",
    ]);

    reconciler.reconcile(root([jsx(BoundaryComponent, { value: "A2" }, "a")]));
    expect(lifecycle).toContain("unmount:root/key:b");
    expect(reconciler.dispose().batch.operations.at(-1)?.kind).toBe("commit");
    expect(lifecycle).toContain("unmount:root/key:a");
  });

  it("uses a bounded error boundary for component render failures", () => {
    const errors: ComponentErrorContext[] = [];
    const reconciler = new IncrementalComponentReconciler({
      errorBoundary: (error, context) => {
        expect(error).toBeInstanceOf(Error);
        errors.push(context);
        return text("fallback");
      },
    });
    const result = reconciler.render(FailingComponent, {});
    expect(result.usedErrorBoundary).toBe(true);
    expect(result.error).toBeInstanceOf(Error);
    expect(result.root.props.text).toBe("fallback");
    expect(errors).toEqual([
      expect.objectContaining({ phase: "render", component: FailingComponent, root: null }),
    ]);
  });

  it("reuses an immutable subtree without walking its descendants", () => {
    const stable = root([text("one", "one"), text("two", "two")]);
    const reconciler = new IncrementalComponentReconciler();
    reconciler.reconcile(stable);
    const first = reconciler.stats;
    expect(first.visitedElements).toBe(3);

    reconciler.reconcile(stable);
    expect(reconciler.stats.visitedElements).toBe(0);
    expect(reconciler.stats.reusedSubtrees).toBe(1);
    expect(reconciler.stats.draftLookups).toBe(1);
  });

  it("rejects a draft lookup budget before publishing a partial tree", () => {
    const reconciler = new IncrementalComponentReconciler({ maxDraftLookups: 2 });
    expect(() => reconciler.reconcile(root([text("one"), text("two")]))).toThrow(
      "draft lookup limit",
    );
    expect(reconciler.snapshot().size).toBe(0);
  });

  it("keeps keyed component identity separate from host protocol bytes", () => {
    const reconciler = new IncrementalComponentReconciler();
    const result = reconciler.reconcile(root([jsx(Text, { text: "value" }, "secret-key")]));
    expect(new TextDecoder().decode(result.encoded)).not.toContain("secret-key");
  });

  it("keeps large keyed sibling updates bounded to changed drafts", () => {
    const children = Array.from({ length: 512 }, (_, index) =>
      text(`value-${String(index)}`, `key-${String(index)}`),
    );
    const reconciler = new IncrementalComponentReconciler();
    reconciler.reconcile(root(children));

    const changed = [...children];
    changed[257] = text("changed", "key-257");
    const result = reconciler.reconcile(root(changed));
    expect(result.handles.get("root/key:key-257")).toBeDefined();
    expect(reconciler.stats.visitedElements).toBe(2);
    expect(reconciler.stats.reusedElements).toBe(511);
    expect(reconciler.stats.draftLookups).toBe(513);
  });
});
