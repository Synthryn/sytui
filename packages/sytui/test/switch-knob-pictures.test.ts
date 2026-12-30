// A white knob at the end of its track would merge with a white card: the track has to show round it.
import { describe, expect, it } from "vitest";
import { capture, type CapturedScreen, type CaptureSession } from "../src/testing-pixels.ts";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const APP = new URL("./fixtures/switch-on-white-app.ts", import.meta.url);
const { nodePty } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const skip = nodePty === null || process.platform === "win32";

/** The colours along the middle of the first row, from the pictures: `track` blue or other. */
function middleLine(screen: CapturedScreen): string {
  const y = Math.floor(screen.cellHeight / 2);
  let line = "";
  for (let x = 0; x < 6 * screen.cellWidth; x += 1) {
    let blue = false;
    for (const image of screen.images) {
      const left = x - (image.column * screen.cellWidth + image.offsetX);
      const top = y - (image.row * screen.cellHeight + image.offsetY);
      if (left < 0 || top < 0 || left >= image.width || top >= image.height) continue;
      const at =
        (Math.floor((top * image.sourceHeight) / image.height) * image.sourceWidth +
          Math.floor((left * image.sourceWidth) / image.width)) *
        4;
      const [red = 0, green = 0, shade = 0, alpha = 0] = image.rgba.subarray(at, at + 4);
      if (alpha > 200) blue = shade > 180 && red < 140 && green < 140;
    }
    line += blue ? "t" : ".";
  }
  return line;
}

function shown(): Promise<CaptureSession> {
  return capture(APP, {
    columns: 20,
    rows: 3,
    cell: { width: 10, height: 20 },
    nodeArguments: ["--import", "tsx"],
    ...(nodePty === null ? {} : { pty: nodePty }),
  });
}

describe.skipIf(skip)("a switched-on switch in pixels", () => {
  it("shows its track on both sides of the knob", async () => {
    const session = await shown();
    try {
      expect(middleLine(session.screen())).toMatch(/t+\.{8,}t+/u);
    } finally {
      await session.close();
    }
  });
});
