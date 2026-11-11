import { describe, expect, it } from "vitest";

import { createElement } from "../../src/jsx/elements.ts";
import { childIdentityFor } from "../../src/jsx/child-identity.ts";

describe("child identity formatting", () => {
  it("preserves positional identity bytes", () => {
    expect(childIdentityFor("root", createElement("view"), 3)).toBe("root/index:3");
  });

  it("encodes keyed identity bytes", () => {
    expect(childIdentityFor("root/index:0", createElement("view", {}, undefined, "a/b?"), 1)).toBe(
      "root/index:0/key:a%2Fb%3F",
    );
  });
});
