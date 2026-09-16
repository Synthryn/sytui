import { describe, expect, it } from "vitest";

import { createNativeFacadeResizeHandler } from "../src/native-facade-resize.ts";
import { FakeNativeSession } from "./native-facade-fixtures.ts";

describe("native facade physical resize", () => {
  it("forwards a physical resize when the mapped footer viewport is unchanged", async () => {
    const session = new FakeNativeSession();
    const resize = createNativeFacadeResizeHandler({
      committedViewport: { columns: 80, rows: 12 },
      disposed: () => false,
      disposing: () => false,
      interaction: undefined,
      notifySourceCommit: () => undefined,
      rootCommitSource: undefined,
      routeGeneration: "1",
      viewport: { columns: 80, rows: 12 },
      renderDimensions: () => ({ columns: 80, rows: 12 }),
      session: () => session,
      setCommittedViewportEpoch: () => undefined,
      setViewportEpoch: () => undefined,
      viewportEpoch: () => 0n,
    });

    await resize(80, 24);
    await resize(80, 12);

    expect(session.resizes).toEqual([
      [80, 24],
      [80, 12],
    ]);
  });
});
