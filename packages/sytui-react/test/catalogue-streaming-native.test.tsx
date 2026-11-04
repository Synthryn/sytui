import { StrictMode, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import * as UI from "@sytui/react";
import { testRender } from "../../sytui-testing/src/index.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

const entries = Array.from({ length: 30 }, (_, index) => ({
  id: `row-${String(index)}`,
  content: `line ${String(index)}\nwrapped detail`,
  kind: "plain" as const,
}));
const surfaces: readonly [string, (count: number) => ReactElement][] = [
  [
    "Transcript",
    (count) => (
      <UI.Transcript
        id={402n}
        entries={entries.slice(0, count)}
        followTail={false}
        maxMaterialized={30}
      />
    ),
  ],
  [
    "LogViewer",
    (count) => (
      <UI.LogViewer
        id={402n}
        entries={entries.slice(0, count).map((entry) => ({ id: entry.id, message: entry.content }))}
        followTail={false}
        maxMaterialized={30}
      />
    ),
  ],
  [
    "AgentStream",
    (count) => (
      <UI.AgentStream
        id={402n}
        entries={entries.slice(0, count).map((entry) => ({
          id: entry.id,
          kind: "assistant",
          status: "completed",
          content: entry.content,
        }))}
        followTail={false}
        maxMaterialized={30}
      />
    ),
  ],
];

describe("React continuous commits with Rust measured scrolling", () => {
  it.each(surfaces)(
    "retains %s measured offset and child identity while streaming",
    async (_name, surface) => {
      const root = UI.createRoot();
      const commit = (count: number): void =>
        root.render(
          <StrictMode>
            <scroll-area
              id={401n}
              offsetRow={2}
              style={{
                layout: {
                  height: { kind: "cells", value: 6 },
                  overflow: "scroll",
                  overflowY: "scroll",
                },
              }}
            >
              {surface(count)}
            </scroll-area>
          </StrictMode>,
        );
      commit(10);
      const renderer = testRender(reactRootFrameSource(root), {
        viewport: { columns: 40, rows: 12 },
      });
      try {
        const initial = renderer.native.applied.geometry?.placements.find(
          (placement) => placement.node === "401",
        );
        if (initial === undefined) throw new Error("missing native scroll geometry");
        expect(initial.scrollExtent.height).toBeGreaterThan(initial.contentRect.height);
        expect(initial.scrollOffset.rows).toBe(2);
        expect(initial.visibleChildAnchor).toBeDefined();
        expect(initial.visibleChildAnchor).not.toBeNull();
        const child = renderer.native.applied.geometry?.placements.find(
          (placement) => placement.node === "402",
        );
        if (child === undefined) throw new Error("missing native stream geometry");
        for (let count = 11; count <= 20; count += 1) {
          commit(count);
          await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
          const geometry = renderer.native.applied.geometry;
          const measured = geometry?.placements.find((placement) => placement.node === "401");
          expect(measured?.scrollOffset.rows).toBe(2);
          expect(measured?.visibleChildAnchor).toEqual(initial.visibleChildAnchor);
          expect(measured?.scrollExtent.height).toBeGreaterThanOrEqual(initial.scrollExtent.height);
          expect(geometry?.placements.find((placement) => placement.node === "402")).toMatchObject({
            nativeNode: child.nativeNode,
            generation: child.generation,
          });
          expect(renderer.native.acknowledgement.accepted).toBe(true);
        }
      } finally {
        renderer.dispose();
        root.unmount();
      }
    },
  );
});
