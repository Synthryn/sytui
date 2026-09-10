import { describe, expect, it } from "vitest";

import type { UIActionContext } from "@sytui/jsx";
import { createApp, staticSource, type SytuiKeymapCommandSpec } from "../src/index.ts";
import {
  appOptions,
  responsiveSessionAction,
  pointerEventAt,
  requireHitRegion,
  requireInteractionArtifacts,
  TestInput,
  TestOutput,
} from "./public-facade-fixtures.tsx";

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
    const app = createApp({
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
      const app = createApp({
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
