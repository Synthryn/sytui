import { describe, expect, it } from "vitest";
import type { TextWrapProvider } from "../../src/jsx/index.ts";

import { createTerminalAppFacade } from "../../src/host/index.ts";
import { fixture, resource } from "./app-fixture.ts";
import { frame } from "./frame-fixture.ts";

describe("terminal app facade text wrap context", () => {
  it("hands source renders the native Rust wrap provider", async () => {
    const state = fixture({ reads: [{ outcome: "eof" }] });
    const seen: (TextWrapProvider | undefined)[] = [];
    const facade = createTerminalAppFacade({
      host: state.host,
      interaction: state.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source: {
        getSnapshot: () => "init",
        render: (snapshot, context) => {
          seen.push(context?.textWrap);
          return snapshot;
        },
        subscribe: () => () => undefined,
      },
      renderRoot: (root) => frame("1", root),
    });

    await facade.run();

    const provider = seen[0];
    expect(provider).toBeDefined();
    // The provider is the real native wrap: "ab cd" at 3 columns is two word-first rows.
    const window = provider?.window({ text: "ab cd", columns: 3, firstRow: 0, rowLimit: 4 });
    expect(window?.rows.map((row) => row.text)).toEqual(["ab ", "cd"]);
  });
});
