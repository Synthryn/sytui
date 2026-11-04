import { EventEmitter } from "node:events";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { createReactApp } from "sytui";
import { Button } from "sytui/ui";
import { NativeSource } from "../../sytui-react/src/index.ts";
import { createTestFrameSource } from "../../sytui/test/support/frame-producer.ts";

describe("React native source migration", () => {
  it("publishes same-snapshot controller notifications before the next input", async () => {
    const input = Object.assign(new EventEmitter(), {
      isTTY: false,
      pause: (): void => undefined,
      resume: (): void => undefined,
    });
    const output = Object.assign(new EventEmitter(), {
      isTTY: false,
      columns: 30,
      rows: 4,
      write: (_bytes: Uint8Array): boolean => true,
    });
    const labels = ["Open", "Close"];
    const commands = ["open", "close"];
    let open = false;
    let closed = 0;
    const source = createTestFrameSource({
      initialState: null,
      render: () =>
        Button({
          id: "toggle",
          label: labels[Number(open)],
          commandId: commands[Number(open)],
        }),
    });
    const app = createReactApp({
      element: createElement(NativeSource<null>, { source }),
      actions: { close: () => void (closed += 1), open: () => undefined },
      advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
    });
    try {
      await app.start();
      open = true;
      source.invalidate("controller");
      await app.whenIdle();
      expect(
        app.interaction.artifacts?.accessibility.nodes.some((node) => node.name === "Close"),
      ).toBe(true);
      const receipt = await app.interaction.dispatchAsync({
        type: "key",
        key: "enter",
        modifiers: [],
        routeGeneration: "1",
      });
      expect(receipt.ok).toBe(true);
      expect(closed).toBe(1);
    } finally {
      await app.close();
      source.dispose();
    }
  });
});
