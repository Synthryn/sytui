import { StrictMode } from "react";
import { describe, expect, it } from "vitest";
import { AgentStreamController } from "@sytui/controllers";
import { resolveViewportElement, type UIElement } from "@sytui/jsx";
import * as Native from "@sytui/ui";
import * as UI from "@sytui/react";

function content(element: UIElement): unknown {
  return { kind: element.kind, props: element.props, children: element.children.map(content) };
}

describe("React streaming native ownership", () => {
  it("retains paused log anchors and agent tails through append, resize and keyed commits", () => {
    const logs = new Native.LogViewerController({
      entries: [
        { id: "a", message: "first" },
        { id: "b", message: "second" },
      ],
    });
    logs.pause();
    const stream = new AgentStreamController();
    const root = UI.createRoot();
    const render = (reverse: boolean): void => {
      const children = [
        <UI.LogViewer key="logs" controller={logs} maxMaterialized={1} />,
        <UI.AgentStream key="stream" controller={stream} maxMaterialized={1} />,
      ];
      root.render(<StrictMode>{reverse ? children.toReversed() : children}</StrictMode>);
    };
    try {
      render(false);
      const keys = root.snapshot.element.children.map((element) => element.key);
      for (let index = 0; index < 20; index += 1) {
        const id = `entry-${String(index)}`;
        logs.append({ id, message: `log ${String(index)}` });
        expect(
          stream.append({
            id,
            kind: "assistant",
            status: "completed",
            content: `agent ${String(index)}`,
          }).ok,
        ).toBe(true);
        render(index % 2 === 0);
        const native = [
          Native.LogViewer({ controller: logs, maxMaterialized: 1 }),
          Native.AgentStream({ controller: stream, maxMaterialized: 1 }),
        ];
        for (const [slot, key] of keys.entries()) {
          const actual = root.snapshot.element.children.find((element) => element.key === key);
          const expected = native[slot];
          if (actual === undefined || expected === undefined)
            throw new Error("stream identity changed");
          for (const columns of [20, 80]) {
            const context = { viewport: { columns, rows: 8 } };
            expect(content(resolveViewportElement(actual, context))).toEqual(
              content(resolveViewportElement(expected, context)),
            );
          }
        }
      }
      expect(logs.snapshot.paused).toBe(true);
      logs.resume();
      render(false);
      expect(
        content(
          resolveViewportElement(root.snapshot.element.children[0], {
            viewport: { columns: 20, rows: 8 },
          }),
        ),
      ).toEqual(
        content(
          resolveViewportElement(Native.LogViewer({ controller: logs, maxMaterialized: 1 }), {
            viewport: { columns: 20, rows: 8 },
          }),
        ),
      );
    } finally {
      root.unmount();
    }
    expect(stream.snapshot.entries).toHaveLength(20);
  });
});
