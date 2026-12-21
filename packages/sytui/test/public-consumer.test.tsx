import { describe, expect, it } from "vitest";
import type { SytuiInputKeyEvent } from "@synthryn/sytui";
import { createHostedApp } from "../src/host-internal.ts";
import { ArrowInput } from "./fixtures/public-consumer.tsx";

describe("public TSX consumer surface", () => {
  it("loads sytui JSX imports and routes an arrow key through the app", async () => {
    let receivedKey: SytuiInputKeyEvent | null = null;
    const app = createHostedApp({
      element: <ArrowInput value="ready" />,
      interactionOptions: {
        onKey: (event) => {
          receivedKey = event;
          return event.key.startsWith("Arrow");
        },
      },
    });
    const result = app.interaction.dispatch({
      key: "ArrowRight",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });

    expect(result).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect((receivedKey as SytuiInputKeyEvent | null)?.key).toBe("ArrowRight");
    await app.close();
  });
});
