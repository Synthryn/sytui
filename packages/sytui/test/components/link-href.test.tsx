import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement as h } from "react";
import { Link } from "../../src/components/link/link.ts";
import { Markdown } from "../../src/components/markdown/markdown.ts";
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

const spawn = vi.hoisted(() =>
  vi.fn<() => object>(() => ({ on: vi.fn<() => void>(), unref: vi.fn<() => void>() })),
);
vi.mock("node:child_process", async (original) => ({ ...(await original()), spawn }));

describe("a link with an address and no handler", () => {
  beforeEach(() => {
    for (const name of ["SSH_TTY", "SSH_CONNECTION", "SSH_CLIENT"]) vi.stubEnv(name, "");
    process.stdout.isTTY = true;
    spawn.mockClear();
  });
  afterEach(() => {
    process.stdout.isTTY = false;
    vi.unstubAllEnvs();
  });

  it.each([
    ["a Link", h(Link, { href: "https://example.com/" }, "site")],
    ["an anchor", h("a", { href: "https://example.com/" }, "site")],
    ["a Markdown link", h(Markdown, { source: "[site](https://example.com/)", copyable: false })],
  ])("opens it from %s on Enter", async (_name, link) => {
    const view = await render(link);
    await view.user.keyboard("{Tab}{Enter}");
    expect(spawn).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.arrayContaining(["https://example.com/"]),
      expect.anything(),
    );
    await view.unmount();
  });

  it("leaves the press on an address it cannot open to the row around the anchor", async () => {
    let presses = 0;
    const view = await render(
      h("div", { onClick: () => (presses += 1) }, h("a", { href: "#section" }, "site")),
    );
    await view.user.press(view.getByRole("link"));
    expect(presses).toBe(1);
    await view.unmount();
  });
});
