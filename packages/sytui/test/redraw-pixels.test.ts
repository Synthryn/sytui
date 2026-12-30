// A frame that redraws only what changed, a frame that repaints the screen and the first frame must
// leave the same pixels for the same state, round corners included.
import { describe, expect, it } from "vitest";
import { capture, diffPixels, pixelGolden, type CaptureSession } from "../src/testing-pixels.ts";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const APP = new URL("./fixtures/corners-app.ts", import.meta.url);
const { nodePty } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const skip = nodePty === null || process.platform === "win32";
const F2 = "\u001bOQ";

const open = (component: string): Promise<CaptureSession> =>
  capture(APP, {
    columns: 30,
    rows: 8,
    cell: { width: 10, height: 20 },
    nodeArguments: ["--import", "tsx"],
    env: { SYTUI_TEST_COMPONENT: component },
    ...(nodePty === null ? {} : { pty: nodePty }),
  });

/** A new size and the old one again: the terminal is repainted in full. */
async function repaint(session: CaptureSession): Promise<void> {
  await session.resize(31, 8);
  await session.resize(30, 8);
}

describe.skipIf(skip)("filled, rounded components", () => {
  it.each(["button", "toggle-button", "badge", "chip", "tab", "tag", "card", "input"])(
    "%s looks the same in its first frame, redrawn and repainted",
    async (component) => {
      const session = await open(component);
      try {
        const first = pixelGolden(session.screen());
        expect(session.screen().images.length).toBeGreaterThan(0);
        await session.input(F2);
        expect(session.screen().images).toEqual([]);
        await session.input(F2);
        expect(diffPixels(pixelGolden(session.screen()), first)).toEqual([]);
        await repaint(session);
        expect(diffPixels(pixelGolden(session.screen()), first)).toEqual([]);
      } finally {
        await session.close();
      }
    },
  );

  it("draws a focus ring the same redrawn and repainted", async () => {
    const session = await open("focused-button");
    try {
      const unringed = pixelGolden(session.screen());
      // The first key press makes the focus visible.
      await session.input("\r");
      const ringed = pixelGolden(session.screen());
      expect(diffPixels(ringed, unringed)).not.toEqual([]);
      await repaint(session);
      expect(diffPixels(pixelGolden(session.screen()), ringed)).toEqual([]);
    } finally {
      await session.close();
    }
  });
});
