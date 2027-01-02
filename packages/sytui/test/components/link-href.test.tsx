import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement as h } from "react";
import { Link } from "../../src/components/link/link.ts";
import { Markdown } from "../../src/components/markdown/markdown.ts";
import { render, type TestHandle, type User } from "../../src/testing.ts";
import { run } from "../../src/index.ts";
import { TestInputStream, TestOutputStream } from "../../src/testing-streams.ts";
import { TextSelectionController } from "../../src/controllers/index.ts";
import { createHostedApp } from "../../src/react-app.ts";
import { appOptions, TestInput, TestOutput } from "../public-facade-fixtures.ts";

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

  it.each([
    ["a Link", h(Link, { href: "https://example.com/" }, "site")],
    ["an anchor", h("a", { href: "https://example.com/" }, "site")],
    ["a Markdown link", h(Markdown, { source: "[site](https://example.com/)", copyable: false })],
  ])("opens it from %s once on a click where text is pixels", async (_name, link) => {
    const view = await render(link, { renderer: "kitty" });
    await view.user.press(view.getByRole("link"));
    expect(spawn).toHaveBeenCalledOnce();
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

  it("selects from the first character of a Markdown link, and opens it on a still click", async () => {
    const selection = new TextSelectionController({ active: true });
    const input = new TestInput();
    const options = appOptions(input, new TestOutput());
    const app = createHostedApp({
      ...options,
      advanced: { ...options.advanced, remote: false },
      element: h(Markdown, { source: `[website](${URL_A}) end`, copyable: false }),
      textSelection: selection,
    });
    await app.start();
    await app.whenIdle();
    const report = async (bytes: string): Promise<void> => {
      input.emit("data", Buffer.from(bytes));
      await app.whenIdle();
    };
    await report("\u001b[<0;1;1M\u001b[<32;7;1M\u001b[<0;7;1m");
    expect(selection.copy()).toBe("website");
    expect(opened()).toEqual([]);
    await report("\u001b[<0;3;1M\u001b[<0;3;1m");
    expect(opened()).toEqual([[URL_A]]);
    await app.close();
  });

  // As without opening: a click reaches the box, Enter on the link does not.
  it.each([
    ["Enter", async (user: User) => user.keyboard("{Tab}{Tab}{Enter}"), 0],
    ["a click", async (user: User, link: TestHandle) => user.press(link), 1],
  ])("opens on %s and leaves the box around the link as it was", async (_name, act, presses) => {
    for (const openLinks of [false, true]) {
      const press = vi.fn<() => void>();
      const view = await render(
        h("div", { onClick: press }, h("a", { href: URL_A }, "go"), h("span", null, " on")),
        { openLinks },
      );
      await act(view.user, view.getByRole("link"));
      expect(press).toHaveBeenCalledTimes(presses);
      await view.unmount();
    }
    expect(opened()).toEqual([[URL_A]]);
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
