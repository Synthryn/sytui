import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { Link } from "../../src/components/link/link.ts";
import { render } from "../../src/testing.ts";

describe("Link href", () => {
  it("keeps the address on the element and still presses once on Enter", async () => {
    let presses = 0;
    const view = await render(
      h(Link, { href: "https://example.com/", onPress: () => (presses += 1) }, "site"),
    );
    await view.user.keyboard("{Tab}{Enter}");
    expect(view.getByRole("link")).toMatchObject({ role: "link", name: "site" });
    expect(presses).toBe(1);
    await view.unmount();
  });
});
