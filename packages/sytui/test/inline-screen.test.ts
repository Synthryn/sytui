import { describe, expect, it, vi } from "vitest";
import { bindNativeInlineScreen, createInlineScreen } from "../src/host/inline-screen.ts";
import { screenGeometry } from "../src/host/screen.ts";

/** How often the footer is asked for again after `row` is written above three rows of 40x12. */
async function repaintsAfter(row: string): Promise<number> {
  const repaintInFull = vi.fn<() => void>();
  const geometry = screenGeometry(
    { screenMode: "split-footer", footerHeight: 3, externalOutputMode: "passthrough" },
    { columns: 40, rows: 12 },
  );
  const inline = createInlineScreen(
    { repaintInFull },
    {
      snapshot: { geometry, requestedFooterHeight: 3 },
      invalidateBaseline: () => undefined,
      setFooterHeight: () => undefined,
    },
    null,
  );
  bindNativeInlineScreen(inline, { writeAbove: () => Promise.resolve() });
  await inline.writeAbove(["short", row]);
  return repaintInFull.mock.calls.length;
}

describe("a line written above the footer", () => {
  it("has the footer drawn again when it is taller than the room above it", async () => {
    // Nine rows of 40 columns; a wide character does not split at the edge.
    expect(await repaintsAfter("x".repeat(361))).toBe(1);
    expect(await repaintsAfter("\u6f22".repeat(181))).toBe(1);
  });

  it("leaves the footer alone when it fits, however many styles it has", async () => {
    expect(await repaintsAfter("x".repeat(100))).toBe(0);
    expect(await repaintsAfter("\u001b[38;2;10;20;30mx\u001b[0m".repeat(40))).toBe(0);
  });
});
