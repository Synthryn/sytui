import { describe, expect, it } from "vitest";

import { createTerminalApp } from "../../src/host/index.ts";
import { fixture, resource } from "./app-fixture.ts";
import { artifactA, artifactB } from "./app-support.ts";
import { frame } from "./frame-fixture.ts";

/** Node 4 is a button that the first frame shows and the later ones do not. */
const BUTTON = { column: 15, row: 1 };

/**
 * An app whose next frame removes a button while the user keeps clicking it: another press lands
 * whenever that frame is made, `clicks` times in all.
 */
function appWithVanishingButton(clicks: number) {
  const { host, interaction } = fixture();
  const state = { renders: 0, pressed: 0, refused: 0 };
  const press = async (): Promise<void> => {
    if (state.pressed >= clicks) return;
    state.pressed += 1;
    const pressed = await interaction.dispatchAsync({
      type: "mouse",
      action: "press",
      button: "primary",
      ...BUTTON,
      delta: 0,
      modifiers: [],
      pointerId: 1,
      routeGeneration: "test",
    });
    if (!pressed.ok) state.refused += 1;
  };
  const app = createTerminalApp({
    host,
    interaction,
    profile: { kind: "plain" },
    resourceProfile: resource(),
    render: async () => {
      state.renders += 1;
      const id = String(state.renders);
      if (state.renders === 1) return { artifacts: artifactA(2, 1n), frame: frame(id, "with") };
      await press();
      return { artifacts: artifactB(BigInt(id)), frame: frame(id, "gone") };
    },
  });
  return { app, interaction, state };
}

describe("presses on a button that the next frame removes", () => {
  it("are given up, however many come while the frame is made", async () => {
    const { app, interaction, state } = appWithVanishingButton(100);
    await app.start();

    await app.requestRender();

    expect(app.snapshot.state).toBe("active");
    expect(state.refused).toBe(0);
    expect(interaction.artifacts?.targets.some((target) => target.nodeId === 4n)).toBe(false);
    expect(state.pressed).toBeLessThan(100);
    await app.close();
  });
});
