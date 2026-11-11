import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";

function stroke(key: string): { readonly key: string } {
  return { key };
}

describe("command conflict diagnostics", () => {
  it("deduplicates repeated route declarations", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "primary.open",
        title: "open",
        source: "application",
        keyboardRoutes: [{ keys: [stroke("o")] }, { keys: [stroke("o")] }],
        pointerRoutes: [
          { gesture: "activate", button: "primary" },
          { gesture: "activate", button: "primary" },
        ],
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.register({
        id: "fallback.open",
        title: "open fallback",
        source: "library",
        keyboardRoutes: [{ keys: [stroke("o")] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });

    expect(registry.diagnostics()).toEqual([
      {
        input: "keyboard",
        signature: "o",
        winner: "primary.open",
        loser: "fallback.open",
        winnerSource: "application",
        loserSource: "library",
      },
      {
        input: "pointer",
        signature: "activate:primary",
        winner: "primary.open",
        loser: "fallback.open",
        winnerSource: "application",
        loserSource: "library",
      },
    ]);
  });
});
