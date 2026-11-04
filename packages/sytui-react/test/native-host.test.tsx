import { EventEmitter } from "node:events";
import { useState, type ReactElement } from "react";
import { expect, it, vi } from "vitest";
import { createRoot, type UIActionContext } from "@sytui/react";
import { DEFAULT_THEME } from "../../sytui-core/src/index.ts";
import { createSourceApp } from "../../sytui/src/host-app.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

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
    const app = createSourceApp({
      source: reactRootFrameSource(root),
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
      await app.whenIdle();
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
      expect(root.snapshot.element.children[0]?.props.text).toBe("2");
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

it.each([false, true])(
  "keeps streaming callbacks current across native input batches (disable=%s)",
  async (disable) => {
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
    const calls: string[] = [];
    function Streaming({ chunk, disabled }: { chunk: number; disabled: boolean }): ReactElement {
      const [count, setCount] = useState(0);
      return (
        <view
          id={1n}
          semantics={{ role: "button", state: { disabled } }}
          style={{
            interaction: { focusable: true },
            layout: {
              height: { kind: "cells", value: 1 },
              width: { kind: "cells", value: 16 },
            },
          }}
          bindings={[
            {
              commandId: "stream.activate",
              keyboardRoutes: [{ keys: ["Enter"] }],
              pointerRoutes: [{ gesture: "activate", button: "primary" }],
            },
          ]}
          onAction={(context) => {
            calls.push(`${chunk}:${count}:${context.inputRoute}`);
            setCount(count + 1);
          }}
        >
          <text>{`${chunk}:${count}`}</text>
        </view>
      );
    }
    const root = createRoot();
    root.render(<Streaming chunk={0} disabled={false} />);
    const app = createSourceApp({
      source: reactRootFrameSource(root),
      actions: root.actionRegistry,
      advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
    });
    const key = { key: "enter", modifiers: [], routeGeneration: "1", type: "key" } as const;
    const pointer = {
      button: "primary",
      column: 0,
      delta: 0,
      modifiers: [],
      routeGeneration: "1",
      row: 0,
      type: "mouse",
    } as const;
    try {
      await app.start();
      for (let chunk = 1; chunk <= 3; chunk += 1) {
        root.render(<Streaming chunk={chunk} disabled={false} />);
        await app.interaction.dispatchAsync({ ...pointer, action: "press" });
        await app.interaction.dispatchAsync({ ...pointer, action: "release" });
        await app.interaction.dispatchAsync(key);
      }
      expect(calls).toEqual([
        "1:0:pointer",
        "1:1:keyboard",
        "2:2:pointer",
        "2:3:keyboard",
        "3:4:pointer",
        "3:5:keyboard",
      ]);
      root.render(<Streaming chunk={4} disabled={disable} />);
      let errorCode: string | null = null;
      if (disable) {
        const result = await app.interaction.dispatchAsync(key);
        errorCode = result.ok ? null : result.error.code;
      } else {
        const step = app.step();
        input.emit("data", Uint8Array.of(0x0d, 0x0d, 0x0d));
        await step;
      }
      expect(errorCode).toBe(disable ? "interaction-event-failed" : null);
      expect(calls.slice(6)).toEqual(
        disable ? [] : ["4:6:keyboard", "4:7:keyboard", "4:8:keyboard"],
      );
      expect(calls).toHaveLength(disable ? 6 : 9);
    } finally {
      await app.close();
      root.unmount();
    }
  },
);
