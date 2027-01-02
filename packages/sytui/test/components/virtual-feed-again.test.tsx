/** @jsxImportSource @synthryn/sytui */
import { afterEach, describe, expect, it } from "vitest";
import { openFeed, type OpenFeed } from "./virtual-feed-support.tsx";

const TARGET = 120;
let opened: OpenFeed | null = null;

/**
 * Jumps to an item far outside the window and, in the layout that first gives it a place, asks for
 * it once more through its own handle.
 */
async function askTwice(
  followTail: boolean,
  block: "start" | "nearest" | "end",
  from: number | null,
): Promise<OpenFeed> {
  opened = await openFeed({ followTail, from });
  const { feed, message, atLayout, settle } = opened;
  atLayout(TARGET, 0, () => message(TARGET).scrollIntoView({ block }));
  feed().scrollToIndex(TARGET, "start");
  await settle();
  return opened;
}

describe("a VirtualFeed asked for an item by scrollToIndex() and then by scrollIntoView()", () => {
  afterEach(async () => {
    await opened?.result.unmount();
    opened = null;
  });

  it.each(
    [true, false].flatMap((followTail) =>
      (["start", "nearest", "end"] as const).flatMap((block) =>
        [null, 20, 159].map((from) => ({ followTail, block, from })),
      ),
    ),
  )("shows it: followTail $followTail, $block, from $from", async ({ followTail, block, from }) => {
    const { result, feed } = await askTwice(followTail, block, from);
    expect(result.frame()).toContain(`m${TARGET}.1`);
    expect(feed().isAtTail()).toBe(false);
  });
});
