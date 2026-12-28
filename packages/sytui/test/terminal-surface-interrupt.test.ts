import { describe, expect, it, vi } from "vitest";

import { createReadHandler } from "../src/app-lifecycle.ts";

const ctrlC = {
  events: [{ type: "key", key: "c", modifiers: ["ctrl"], eventType: "press" }],
};

describe("Ctrl+C with a pane that takes it", () => {
  it.each([
    { captured: true, closes: 0 },
    { captured: false, closes: 1 },
  ])("ends the app $closes times when captured is $captured", ({ captured, closes }) => {
    const close = vi.fn<() => void>();
    const read = createReadHandler(undefined, undefined, close, () => captured);
    expect(read).toBeDefined();
    Reflect.apply(Object(read), undefined, [ctrlC]);
    expect(close).toHaveBeenCalledTimes(closes);
  });
});
