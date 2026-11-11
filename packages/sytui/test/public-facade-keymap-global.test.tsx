import { describe, expect, it } from "vitest";

import { Button } from "./support/native-elements.ts"
import type { UIActionContext } from "@sytui/jsx";
import {
  appOptions,
  pointerEventAt,
  requireHitRegion,
  requireInteractionArtifacts,
  TestInput,
  TestOutput,
} from "./public-facade-fixtures.tsx";
import { createSourceApp } from "../src/host-app.ts";
import type { FrameSource } from "../src/host-source.ts";

function source(): FrameSource<null> {
  return {
    getSnapshot: () => null,
    render: () => (
      <view>
        <Button id={21} commandId="page.Catalogue">
          Catalogue
        </Button>
        <Button id={22}>Welcome</Button>
      </view>
    ),
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

function appWithGlobalShortcut(calls: UIActionContext[]) {
  return createSourceApp({
    ...appOptions(new TestInput(), new TestOutput()),
    actions: {
      "page.Catalogue": (context): void => {
        calls.push(context);
      },
    },
    keymap: [{ id: "page.Catalogue", title: "open catalogue", source: "application", keys: "F2" }],
    source: source(),
  });
}

describe("application shortcut that shares a command with a scene button", () => {
  it("dispatches from an unrelated focused node exactly once", async () => {
    const calls: UIActionContext[] = [];
    const app = appWithGlobalShortcut(calls);
    try {
      await app.start();
      expect(app.interaction.focus(22n)).toEqual({ ok: true, value: 22n });

      const result = await app.interaction.dispatchAsync({
        type: "key",
        key: "F2",
        modifiers: [],
        routeGeneration: "1",
      });

      expect(result).toMatchObject({ ok: true, value: { handled: true } });
      expect(calls).toEqual([
        expect.objectContaining({
          commandId: "page.Catalogue",
          inputRoute: "keyboard",
          nodeId: "22",
        }),
      ]);
    } finally {
      await app.close();
    }
  });

  it("keeps the focused scene button's own Enter route targeted at that button", async () => {
    const calls: UIActionContext[] = [];
    const app = appWithGlobalShortcut(calls);
    try {
      await app.start();
      expect(app.interaction.focus(21n)).toEqual({ ok: true, value: 21n });

      const result = await app.interaction.dispatchAsync({
        type: "key",
        key: "Enter",
        modifiers: [],
        routeGeneration: "1",
      });

      expect(result).toMatchObject({ ok: true, value: { handled: true } });
      expect(calls).toEqual([
        expect.objectContaining({
          commandId: "page.Catalogue",
          inputRoute: "keyboard",
          nodeId: "21",
        }),
      ]);
    } finally {
      await app.close();
    }
  });

  it("keeps the scene button pointer route working", async () => {
    const calls: UIActionContext[] = [];
    const app = appWithGlobalShortcut(calls);
    try {
      await app.start();
      const region = requireHitRegion(
        requireInteractionArtifacts(app.interaction.artifacts).hitRegions,
        21n,
      );
      const pointer = pointerEventAt(region);

      await app.interaction.dispatchAsync({ ...pointer, action: "press" });
      const release = await app.interaction.dispatchAsync({ ...pointer, action: "release" });

      expect(release).toMatchObject({ ok: true, value: { handled: true } });
      expect(calls).toEqual([
        expect.objectContaining({ commandId: "page.Catalogue", inputRoute: "pointer" }),
      ]);
    } finally {
      await app.close();
    }
  });
});
