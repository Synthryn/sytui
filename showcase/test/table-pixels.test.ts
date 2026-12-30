// With pixels a border takes a whole row of layout, which pushed each row's text against the line
// over it. The props and accessibility tables draw their lines as hairlines instead.
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { capture, type CapturedScreen } from "@synthryn/sytui/testing/pixels";
import { ptySupport } from "../../packages/sytui/test/pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../scripts/release/release-package-contract.mjs";

const { nodePty } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const APP = new URL("./pixel-table-app.tsx", import.meta.url);

describe.skipIf(nodePty === null || process.platform === "win32")("props table with pixels", () => {
  it("keeps each row's text midway between its lines", async () => {
    const session = await capture(fileURLToPath(APP), {
      columns: 90,
      rows: 14,
      cell: { width: 10, height: 20 },
      nodeArguments: ["--import", "tsx"],
      ...(nodePty === null ? {} : { pty: nodePty }),
    });
    try {
      const screen = session.screen();
      const top = (image: CapturedScreen["images"][number]): number =>
        image.row * screen.cellHeight + image.offsetY;
      // A hairline is one pixel high; a run of text is one line box high.
      const lines = screen.images
        .filter((image) => image.height === 1)
        .map(top)
        .toSorted((a, b) => a - b);
      // Under the head and between the three rows.
      expect(lines).toHaveLength(3);
      for (const [at, below] of lines.slice(1).entries()) {
        const above = lines[at] ?? 0;
        const words = screen.images.filter(
          (image) => image.height === screen.cellHeight && top(image) > above && top(image) < below,
        );
        expect(words).not.toEqual([]);
        for (const word of words) {
          const over = top(word) - above - 1;
          const under = below - top(word) - word.height;
          expect(Math.abs(over - under)).toBeLessThanOrEqual(2);
        }
      }
    } finally {
      await session.close();
    }
  });
});
