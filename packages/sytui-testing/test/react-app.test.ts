import { EventEmitter } from "node:events";
import { createElement, useEffect, useState, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { createReactApp } from "sytui";
import { Button, Text } from "../../sytui-react/src/index.ts";

describe("React application ownership", () => {
  it("renders React state, receives terminal input and releases effects on close", async () => {
    const input = Object.assign(new EventEmitter(), {
      isTTY: false,
      pause: (): void => undefined,
      resume: (): void => undefined,
    });
    let terminal = "";
    let cleanups = 0;
    const output = Object.assign(new EventEmitter(), {
      isTTY: false,
      columns: 30,
      rows: 4,
      write: (bytes: Uint8Array): boolean => {
        terminal += Buffer.from(bytes).toString("utf8");
        return true;
      },
    });
    function Counter(): ReactElement {
      const [count, setCount] = useState(0);
      useEffect(() => () => void (cleanups += 1), []);
      return Button({
        id: "counter",
        commandId: "counter.increment",
        label: `Count ${count}`,
        onAction: () => setCount((value) => value + 1),
      });
    }
    const app = createReactApp({
      element: createElement(Counter),
      advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
    });
    try {
      await app.start();
      await app.whenIdle();
      expect(terminal).toContain("Count 0");
      terminal = "";
      input.emit("data", Buffer.from("\r"));
      const step = await app.step();
      await app.whenIdle();
      expect(step.outcome).toBe("events");
      expect(terminal).toContain("1");
      expect(
        app.interaction.artifacts?.accessibility.nodes.some((node) => node.name === "Count 1"),
      ).toBe(true);
    } finally {
      expect((await app.close()).outcome).toBe("closed");
    }
    expect(cleanups).toBe(1);
    await app.close();
    expect(cleanups).toBe(1);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  });

  it("unmounts the React tree when host construction rejects its options", () => {
    let cleanups = 0;
    function Screen(): ReactElement {
      useEffect(() => () => void (cleanups += 1), []);
      return Text({ text: "ready" });
    }
    expect(() =>
      createReactApp({
        element: createElement(Screen),
        advanced: { footerHeight: 0, screenMode: "split-footer" },
      }),
    ).toThrow(Error);
    expect(cleanups).toBe(1);
  });
});
