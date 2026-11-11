import { afterEach, describe, expect, it, vi } from "vitest";
import * as hostNode from "../src/host/index.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";
import { createSourceApp } from "../src/host-app.ts";

describe("public terminal dimensions", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    { columns: 96, rows: 28 },
    { columns: 31, rows: 2 },
  ])("forwards explicit public viewport %j to the real terminal assembly", async (dimensions) => {
    const assemble = vi.spyOn(hostNode, "createNodeTerminalApp");
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      render: { defaultViewport: dimensions },
    });
    try {
      expect(assemble).toHaveBeenCalledOnce();
      expect(assemble.mock.calls[0]?.[0].dimensions).toEqual(dimensions);
      expect(app.interaction.snapshot.viewport).toEqual(dimensions);
    } finally {
      await app.close();
    }
  });
});
