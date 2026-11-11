import { createElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";

import type { UIActionContext } from "@sytui/jsx";
import { useRenderContext } from "@sytui/react";
import { Button } from "../src/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { registerLoadedNativeSession } from "../../sytui-host-node/src/native.ts";
import {
  appOptions,
  namedNodeId,
  TestInput,
  TestOutput,
} from "./public-facade-fixtures.ts";
import { FramedFakeNativeSession } from "./native-facade-fixtures.ts";

/** A narrow terminal shows the action button; a wide one shows plain text instead. */
function Responsive(props: { readonly presses: string[] }): ReactElement {
  const { viewport } = useRenderContext();
  return viewport.columns < 40
    ? createElement(Button, { onPress: () => props.presses.push("press") }, "New")
    : createElement("text", null, "wide");
}

describe("public facade keymap commands", () => {
  it("routes a global keyboard action with focused-node context", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const contexts: UIActionContext[] = [];
    const app = createHostedApp({
      ...appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
      actions: {
        "app.quit": (context): void => {
          contexts.push(context);
        },
      },
      keymap: [{ id: "app.quit", title: "quit app", source: "application", keys: "q" }],
      element: createElement(Responsive, { presses: [] }),
    });

    await app.start();
    await app.whenIdle();
    const focusedNodeId = String(app.interaction.snapshot.focusedNodeId);
    expect(focusedNodeId).not.toBe("null");
    const key = { key: "q", modifiers: [], routeGeneration: "1", type: "key" as const };
    await expect(app.interaction.dispatchAsync(key)).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(contexts).toEqual([
      expect.objectContaining({
        commandId: "app.quit",
        inputRoute: "keyboard",
        nodeId: focusedNodeId,
      }),
    ]);
    await app.close();
    session.dispose();
  });

  it("keeps an authored keymap command working while a responsive action appears and disappears", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const calls: UIActionContext[] = [];
    const presses: string[] = [];
    const key = {
      key: "n",
      modifiers: ["ctrl"] as const,
      routeGeneration: "1",
      type: "key" as const,
    };
    const app = createHostedApp({
      ...appOptions(input, output),
      actions: {
        "session.new": (context): void => {
          calls.push(context);
        },
      },
      keymap: [{ id: "session.new", title: "new session", source: "application", keys: "ctrl+n" }],
      element: createElement(Responsive, { presses }),
    });

    await app.start();
    await app.whenIdle();
    const button = namedNodeId(app, "New");
    await expect(app.interaction.dispatchAsync(key)).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(calls).toEqual([
      expect.objectContaining({
        commandId: "session.new",
        inputRoute: "keyboard",
        nodeId: String(button),
      }),
    ]);

    output.columns = 80;
    output.emit("resize");
    await app.step();
    await app.whenIdle();
    expect(app.interaction.artifacts?.accessibility.nodes.map((node) => node.name)).not.toContain(
      "New",
    );
    await expect(app.interaction.dispatchAsync(key)).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(calls).toHaveLength(2);
    expect(presses).toEqual([]);
    await app.close();
  });
});
