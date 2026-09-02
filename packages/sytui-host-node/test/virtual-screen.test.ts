import { describe, expect, it } from "vitest";

import { createVirtualScreen } from "./virtual-screen.ts";

const encoder = new TextEncoder();

describe("virtual terminal screen", () => {
  it("strips unsupported strings and resynchronizes the cursor", () => {
    const bytes = encoder.encode(
      "a\u001b]0;title\u0007\u001b_Gi=1;image\u001b\\\u001bPimage\u001b\\\u001bXsos\u001b\\\u001b^pm\u001b\\\u001b[2;4Hok\u001b[?25l",
    );
    const expected = {
      rows: ["a       ", "   ok   "],
      cursor: { column: 5, row: 1, visible: false },
    };

    for (let split = 0; split <= bytes.length; split += 1) {
      const screen = createVirtualScreen(8, 2);
      screen.apply(bytes.slice(0, split));
      screen.apply(bytes.slice(split));
      expect(screen.snapshot()).toEqual(expected);
    }
  });
});
