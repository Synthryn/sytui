import { describe, expect, it } from "vitest";
import type { MarkupProvider } from "../../src/jsx/index.ts";

import { createTerminalAppFacade } from "../../src/host/index.ts";
import { fixture, resource } from "./app-fixture.ts";
import { frame } from "./frame-fixture.ts";

describe("terminal app facade markup context", () => {
  it("hands source renders the native Rust markup provider", async () => {
    const state = fixture({ reads: [{ outcome: "eof" }] });
    const seen: (MarkupProvider | undefined)[] = [];
    const facade = createTerminalAppFacade({
      host: state.host,
      interaction: state.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source: {
        getSnapshot: () => "init",
        render: (snapshot, context) => {
          seen.push(context?.markup);
          return snapshot;
        },
        subscribe: () => () => undefined,
      },
      renderRoot: (root) => frame("1", root),
    });

    await facade.run();

    const provider = seen[0];
    // The provider is the real native one: a heading parses and a Rust keyword is classed.
    expect(provider?.parseMarkdown("## Hi")[0]).toMatchObject({ kind: "heading", level: 2 });
    const window = provider?.highlight({
      language: "rust",
      code: "fn x() {}",
      firstLine: 0,
      lineLimit: 1,
      parseBudget: 10,
    });
    expect(window?.lines[0]?.[0]).toEqual({ text: "fn", class: "keyword" });
  });
});
