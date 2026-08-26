/** @jsxImportSource sytui */

import { describe, expect, it } from "vitest";
import { createPublicConsumerApp } from "./fixtures/public-consumer.tsx";

describe("public TSX consumer surface", () => {
  it("loads sytui JSX imports and routes an arrow key through the app", async () => {
    const consumer = createPublicConsumerApp();
    const result = consumer.app.interaction.dispatch({
      key: "ArrowRight",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });

    expect(result).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(consumer.lastKey()?.key).toBe("ArrowRight");
    await consumer.app.close();
  });
});
