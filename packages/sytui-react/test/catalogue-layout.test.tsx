import { useEffect, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createElement, lowerSemanticTreeWithMetadata, type UIElement } from "@sytui/jsx";
import * as Native from "@sytui/ui";
import {
  AppShell,
  Box,
  Button,
  CenteredStage,
  Grid,
  Navbar,
  ResponsiveShell,
  createRoot,
} from "@sytui/react";

function scene(element: UIElement, columns: number, rows = 24): unknown {
  const result = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    focusedNodeId: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns, rows },
  });
  if (!result.ok) throw new Error(result.error.code);
  // Normalize generated IDs without dropping parent/child topology.
  const ids = new Map(result.value.scene.nodes.map((node, index) => [node.id, index]));
  return result.value.scene.nodes.map(({ id: _id, children, ...node }) => ({
    ...node,
    children: children.map((id) => ids.get(id)),
  }));
}

function text(value: string): UIElement {
  return createElement("text", { text: value });
}

describe("React layout catalogue", () => {
  it("matches native viewport, breakpoint and named-region lowering", () => {
    const cases: readonly [ReactElement, UIElement][] = [
      [
        <CenteredStage maxWidth={55}>
          <text>Body</text>
        </CenteredStage>,
        Native.CenteredStage({ maxWidth: 55, children: text("Body") }),
      ],
      [
        <Navbar>
          <text>Navigation</text>
        </Navbar>,
        Native.Navbar({ children: text("Navigation") }),
      ],
      [
        <AppShell
          navbar={<text>Nav</text>}
          sidebar={<text>Side</text>}
          legend={<text>Help</text>}
          statusBar={<text>Status</text>}
          commandBar={<text>Commands</text>}
        >
          <text>Body</text>
        </AppShell>,
        Native.AppShell({
          navbar: text("Nav"),
          sidebar: text("Side"),
          legend: text("Help"),
          statusBar: text("Status"),
          commandBar: text("Commands"),
          children: text("Body"),
        }),
      ],
      [
        <Grid
          columns={[10, { kind: "fraction", weight: 1 }]}
          items={[{ id: "cell", column: 2, content: <text>Item</text> }]}
        >
          <text>Child</text>
        </Grid>,
        Native.Grid({
          columns: [10, { kind: "fraction", weight: 1 }],
          items: [{ id: "cell", column: 2, content: text("Item") }],
          children: text("Child"),
        }),
      ],
    ];
    for (const [react, native] of cases) {
      const root = createRoot();
      try {
        root.render(react);
        for (const columns of [20, 39, 40, 80, 120]) {
          for (const rows of [5, 24]) {
            expect(scene(root.source.element, columns, rows)).toEqual(
              scene(createElement("fragment", {}, native), columns, rows),
            );
          }
        }
      } finally {
        root.unmount();
      }
    }
  });

  it("preserves content-part styling and disabled admission across live Navbar resolution", () => {
    const root = createRoot();
    try {
      root.render(
        <Box
          partStyles={{
            content: { className: "fg-muted", style: { interaction: { disabled: true } } },
          }}
        >
          <Navbar id={91n}>Navigation</Navbar>
        </Box>,
      );
      for (const columns of [20, 80]) {
        const result = lowerSemanticTreeWithMetadata(root.source.element, {
          baseRevision: null,
          focusedNodeId: null,
          revision: 1n,
          sessionGeneration: 1n,
          viewport: { columns, rows: 24 },
        });
        if (!result.ok) throw new Error(result.error.code);
        const navbar = result.value.scene.nodes.find((node) => node.id === "91");
        expect(navbar?.style.interaction.disabled).toBe(true);
        expect(navbar?.style.paint.foreground).toBeDefined();
      }
    } finally {
      root.unmount();
    }
  });

  it("matches ResponsiveShell wide, stacked and drawer branches", () => {
    for (const columns of [20, 39, 40, 80]) {
      for (const narrowMode of ["stack", "drawer"] as const) {
        for (const drawerOpen of [false, true]) {
          const root = createRoot();
          try {
            root.render(
              <ResponsiveShell
                columns={columns}
                narrowMode={narrowMode}
                drawerOpen={drawerOpen}
                sidebar={<text>Side</text>}
              >
                <text>Body</text>
              </ResponsiveShell>,
            );
            const native = Native.ResponsiveShell({
              columns,
              narrowMode,
              drawerOpen,
              sidebar: text("Side"),
              children: text("Body"),
            });
            expect(scene(root.source.element, columns)).toEqual(
              scene(createElement("fragment", {}, native), columns),
            );
          } finally {
            root.unmount();
          }
        }
      }
    }
  });

  it("retains keyed region children and dispatches their callbacks once", async () => {
    const effect = vi.fn<() => void>();
    const dispose = vi.fn<() => void>();
    const action = vi.fn<() => void>();
    function Item({ name }: { readonly name: string }): ReactElement {
      useEffect(() => {
        effect();
        return dispose;
      }, []);
      return <Button id={name === "a" ? 1n : 2n} label={name} onAction={action} />;
    }
    const root = createRoot();
    const render = (names: readonly string[]): void =>
      root.render(
        <AppShell
          columns={80}
          sidebar={names.map((name) => (
            <Item key={name} name={name} />
          ))}
        >
          <text>Body</text>
        </AppShell>,
      );
    try {
      render(["a", "b"]);
      render(["b", "a"]);
      expect(effect).toHaveBeenCalledTimes(2);
      expect(dispose).not.toHaveBeenCalled();
      const result = lowerSemanticTreeWithMetadata(root.source.element, {
        baseRevision: null,
        focusedNodeId: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 80, rows: 24 },
      });
      if (!result.ok) throw new Error(result.error.code);
      await expect(
        root.actionRegistry.dispatch(result.value.scene, "1", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        root.actionRegistry.dispatch(result.value.scene, "1", {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(action).toHaveBeenCalledTimes(2);
    } finally {
      root.unmount();
    }
    expect(dispose).toHaveBeenCalledTimes(2);
  });
  it("retains keyed Grid descriptor content through item reorder", () => {
    const mounted = vi.fn<() => void>();
    const disposed = vi.fn<() => void>();
    function Cell({ label }: { readonly label: string }): ReactElement {
      useEffect(() => {
        mounted();
        return disposed;
      }, []);
      return <text>{label}</text>;
    }
    const root = createRoot();
    try {
      for (const names of [
        ["a", "b"],
        ["b", "a"],
      ]) {
        root.render(
          <Grid
            columns={[10, 10]}
            items={names.map((name) => ({
              id: name,
              content: <Cell key={name} label={name} />,
            }))}
          />,
        );
      }
      expect(mounted).toHaveBeenCalledTimes(2);
      expect(disposed).not.toHaveBeenCalled();
    } finally {
      root.unmount();
    }
    expect(disposed).toHaveBeenCalledTimes(2);
  });
});
