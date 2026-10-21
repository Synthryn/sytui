import { EventEmitter } from "node:events";
import { useState, type ReactElement } from "react";
import { expect, it, vi } from "vitest";
import { createRoot, type UIActionContext } from "@sytui/react";
import { createApp } from "../../sytui/src/index.ts";
import { DEFAULT_THEME } from "../../sytui-core/src/index.ts";

it.each(["baseline", "motion", "recipe", "alias"] as const)(
  "runs committed React callbacks through native keyboard and pointer dispatch exactly once with %s styles",
  async (mode) => {
    vi.stubEnv("TERM", "xterm-256color");
    vi.stubEnv("COLORTERM", "");
    vi.stubEnv("NO_COLOR", "");
    const input = Object.assign(new EventEmitter(), {
      isTTY: false,
      pause: (): void => undefined,
      resume: (): void => undefined,
    });
    const output = Object.assign(new EventEmitter(), {
      isTTY: false,
      columns: 20,
      rows: 4,
      write: (_bytes: Uint8Array): boolean => true,
    });
    const calls: UIActionContext[] = [];
    function Counter(): ReactElement {
      const [count, setCount] = useState(0);
      return (
        <view
          id={1n}
          semantics={{ role: "button", name: "Increment" }}
          className={
            mode === "motion"
              ? "transition-opacity duration-200"
              : mode === "alias"
                ? "callback-motion"
                : undefined
          }
          style={{
            ...(mode === "recipe" ? { recipe: "callback-button" } : {}),
            interaction: { focusable: true },
            layout: {
              height: { kind: "cells", value: 1 },
              width: { kind: "cells", value: 16 },
            },
          }}
          bindings={[
            {
              commandId: "counter.increment",
              keyboardRoutes: [{ keys: ["Enter"] }],
              pointerRoutes: [{ gesture: "activate", button: "primary" }],
            },
          ]}
          onAction={(context) => {
            calls.push(context);
            setCount((current) => current + 1);
          }}
        >
          <text>{String(count)}</text>
        </view>
      );
    }
    const root = createRoot();
    root.render(<Counter />);
    const app = createApp({
      source: root.source,
      actions: root.actionRegistry,
      theme: {
        ...DEFAULT_THEME,
        id: "react-callback-theme",
        recipes: {
          ...DEFAULT_THEME.recipes,
          "callback-button": { base: { paint: { foreground: "accent" } } },
        },
        utilityAliases: {
          ...DEFAULT_THEME.utilityAliases,
          "callback-motion": "transition-opacity duration-200",
        },
      },
      advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
    });
    try {
      await app.start();
      const pointer = {
        button: "primary" as const,
        column: 0,
        delta: 0 as const,
        modifiers: [],
        routeGeneration: "1",
        row: 0,
        type: "mouse" as const,
      };
      await app.interaction.dispatchAsync({ ...pointer, action: "press" });
      await app.interaction.dispatchAsync({ ...pointer, action: "release" });
      await app.whenIdle();
      await app.interaction.dispatchAsync({
        key: "enter",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      });
      expect(calls.map((context) => [context.commandId, context.inputRoute])).toEqual([
        ["counter.increment", "pointer"],
        ["counter.increment", "keyboard"],
      ]);
      expect(root.source.element.children[0]?.children[0]?.props.text).toBe("2");
      expect(app.snapshot.framesWritten).toBeGreaterThan(0);
    } finally {
      await app.close();
      root.unmount();
    }
    expect(root.snapshot.status).toBe("disposed");
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  },
);
