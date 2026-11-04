import { describe, expect, it } from "vitest";

import type { UIActionContext } from "@sytui/jsx";
import { type SytuiKeymapCommandSpec } from "../src/index.ts";
import { registerLoadedNativeSession } from "../../sytui-host-node/src/native.ts";
import {
  appOptions,
  responsiveSessionAction,
  pointerEventAt,
  requireHitRegion,
  requireInteractionArtifacts,
  TestInput,
  TestOutput,
} from "./public-facade-fixtures.tsx";
import { FramedFakeNativeSession } from "./native-facade-fixtures.ts";
import { createSourceApp } from "../src/host-app.ts";
import { staticSource } from "./support/frame-producer.ts";

const restrictedKeymapCases: readonly (readonly [string, Partial<SytuiKeymapCommandSpec>])[] = [
  ["focus scope", { focusScopeId: "editor" }],
  [
    "argument schema",
    { argumentSchema: { fields: [{ name: "workspace", kind: "string", required: true }] } },
  ],
  ["context predicate", { contextPredicate: () => true }],
  ["disabled command", { disabled: true }],
];

describe("public facade keymap and scene command merging", () => {
  it("routes a global keyboard action with focused-node context", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const input = new TestInput();
    const contexts: UIActionContext[] = [];
    const app = createSourceApp({
      ...appOptions(input, new TestOutput(), { nativeSession: session }),
      actions: {
        "app.quit": (context): void => {
          contexts.push(context);
        },
      },
      keymap: [{ id: "app.quit", title: "quit app", source: "application", keys: "q" }],
      source: staticSource(responsiveSessionAction()),
    });

    await app.start();
    const focusedNodeId = String(app.interaction.snapshot.focusedNodeId);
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

  it("merges a responsive action text with an authored keymap command", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const calls: UIActionContext[] = [];
    const key = {
      key: "n",
      modifiers: ["ctrl"] as const,
      routeGeneration: "1",
      type: "key" as const,
    };
    const app = createSourceApp({
      ...appOptions(input, output),
      actions: {
        "session.new": (context): void => {
          calls.push(context);
        },
      },
      keymap: [{ id: "session.new", title: "new session", source: "application", keys: "ctrl+n" }],
      source: staticSource(responsiveSessionAction()),
    });

    await app.start();
    await expect(app.interaction.dispatchAsync(key)).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    const region = requireHitRegion(
      requireInteractionArtifacts(app.interaction.artifacts).hitRegions,
      2n,
    );
    const pointer = pointerEventAt(region);
    await app.interaction.dispatchAsync({ ...pointer, action: "press" });
    await expect(
      app.interaction.dispatchAsync({ ...pointer, action: "release" }),
    ).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });

    output.columns = 80;
    output.emit("resize");
    await app.step();
    await expect(app.interaction.dispatchAsync(key)).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(calls).toEqual([
      expect.objectContaining({ commandId: "session.new", inputRoute: "keyboard" }),
      expect.objectContaining({ commandId: "session.new", inputRoute: "pointer" }),
      expect.objectContaining({ commandId: "session.new", inputRoute: "keyboard" }),
    ]);
    await app.close();
  });

  it.each(restrictedKeymapCases)(
    "fails closed for a same-ID scene command with a restricted keymap %s",
    async (_label, restrictions) => {
      const app = createSourceApp({
        ...appOptions(new TestInput(), new TestOutput()),
        keymap: [
          {
            id: "session.new",
            title: "new session",
            source: "application",
            keys: "ctrl+n",
            ...restrictions,
          },
        ],
        source: staticSource(responsiveSessionAction()),
      });

      await expect(app.start()).rejects.toMatchObject({
        code: "SYTUI_APP_ARTIFACT_FAILURE",
      });
    },
  );
});
