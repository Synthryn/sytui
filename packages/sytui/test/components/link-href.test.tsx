import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement as h } from "react";
import { Link } from "../../src/components/link/link.ts";
import { Markdown } from "../../src/components/markdown/markdown.ts";
import { render } from "../../src/testing.ts";
import { run } from "../../src/index.ts";
import { TestInputStream, TestOutputStream } from "../../src/testing-streams.ts";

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

const URL_A = "https://a.example/";
const URL_B = "https://b.example/";
const opened = (): unknown[] => spawn.mock.calls.map((call) => (call as unknown[])[1]);

/** A link on each line. */
const page = (...urls: string[]) =>
  h("div", null, ...urls.map((url) => h("div", { key: url }, h("a", { href: url }, url))));
describe("opening links by press", () => {
  beforeEach(() => {
    for (const name of ["SSH_TTY", "SSH_CONNECTION", "SSH_CLIENT"]) vi.stubEnv(name, "");
    process.stdout.isTTY = true;
    spawn.mockClear();
  });
  afterEach(() => {
    process.stdout.isTTY = false;
    vi.unstubAllEnvs();
  });

  const kinds = [
    ["a Link", (own?: () => void) => h(Link, { href: URL_A, ...(own && { onPress: own }) }, "go")],
    [
      "an anchor",
      (own?: () => void) => h("a", { href: URL_A, ...(own && { onClick: own }) }, "go"),
    ],
    [
      "a Markdown link",
      (own?: () => void) =>
        h(Markdown, {
          source: `[go](${URL_A})`,
          copyable: false,
          ...(own && { onOpenLink: own }),
        }),
    ],
  ] as const;

  it.each(kinds)("with openLinks off, %s opens nothing on a click", async (_name, link) => {
    const view = await render(link(), { openLinks: false });
    await view.user.press(view.getByRole("link"));
    expect(spawn).not.toHaveBeenCalled();
    await view.unmount();
  });

  it.each(kinds)("calls the own handler of %s in both settings", async (_name, link) => {
    for (const openLinks of [true, false]) {
      const own = vi.fn<() => void>();
      const view = await render(link(own), { openLinks });
      await view.user.press(view.getByRole("link"));
      expect(own).toHaveBeenCalledOnce();
      await view.unmount();
    }
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each([
    [true, "link"],
    [false, "tail"],
  ])("with openLinks %s, a Markdown link alone leaves Tab on the %s", async (openLinks, stop) => {
    const view = await render(
      h(
        "div",
        null,
        h("button", { onClick: () => undefined }, "lead"),
        h(Markdown, { source: `[link](${URL_A})`, copyable: false }),
        h("button", { onClick: () => undefined }, "tail"),
      ),
      { openLinks },
    );
    await view.user.keyboard("{Tab}{Tab}");
    expect(view.focused()?.name).toBe(stop);
    await view.unmount();
  });

  it("opens nothing when a selecting drag ends or stays on a link", async () => {
    const view = await render(
      h("div", null, h("span", null, "hello "), h("a", { href: URL_A }, "website")),
    );
    await view.user.pointer({
      column: 1,
      row: 0,
      action: "drag",
      to: { column: 9, row: 0 },
    });
    await view.user.pointer({
      column: 7,
      row: 0,
      action: "drag",
      to: { column: 11, row: 0 },
    });
    expect(opened()).toEqual([]);
    await view.unmount();
  });

  it("opens nothing when the text moves another link under a held button", async () => {
    const view = await render(page(URL_A, URL_B));
    await view.user.pointer({ column: 2, row: 1, action: "down" });
    await view.rerender(page("https://new.example/", URL_A, URL_B));
    await view.user.pointer({ column: 2, row: 1, action: "up" });
    expect(opened()).toEqual([]);
    // The same cell opens what is under it once the text is still.
    await view.user.pointer({ column: 2, row: 1 });
    expect(opened()).toEqual([[URL_A]]);
    await view.unmount();
  });

  it("refuses an openLinks that is no boolean by its name", async () => {
    const handle = run(h("div", null, "x"), {
      // Wrong on purpose: what a program without types can pass.
      ...({ openLinks: "no" } as object),
      advanced: { input: new TestInputStream(40, 10), output: new TestOutputStream(40, 10) },
    });
    await expect(handle.waitUntilExit()).rejects.toThrow("openLinks");
  });
});
