import { describe, expect, it } from "vitest";

import { createActionInteractionOptions, type SytuiInputBinding } from "../src/input-binding.ts";
import { cleanupInputBindingOperations } from "../src/input-clipboard.ts";

function clipboardBinding(unsubscribed: { count: number }): SytuiInputBinding {
  return {
    nodeId: 1n,
    controller: {
      snapshot: { focused: false },
      dispatch: () => ({ ok: true as const, value: undefined }),
      subscribe: () => () => {
        unsubscribed.count += 1;
      },
    },
    clipboard: { capability: { readText: () => Promise.reject(new Error("unused")) } },
  };
}

describe("clipboard cleanup ownership across interaction option wrapping", () => {
  it("releases an inner clipboard lifecycle when cleanup runs on the wrapping options", () => {
    const unsubscribed = { count: 0 };
    const inner = createActionInteractionOptions(
      undefined,
      {},
      undefined,
      [clipboardBinding(unsubscribed)],
      () => null,
      () => null,
    );
    expect(inner).toEqual(expect.any(Object));
    const outer = createActionInteractionOptions(
      inner,
      {},
      undefined,
      [],
      () => null,
      () => null,
    );
    expect(outer).not.toBe(inner);

    cleanupInputBindingOperations(outer);

    expect(unsubscribed.count).toBe(1);
  });
});
