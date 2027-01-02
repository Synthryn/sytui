import { createElement as h, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../src/components/error-boundary/index.ts";
import { Markdown } from "../src/components/markdown/index.ts";
import { latestFocusHost, type DirectInstance } from "../src/react/index.ts";
import { mount, unmountAll } from "./components/support.ts";

const LIMIT = 1_280;

vi.mock(import("../src/react/host-props.ts"), async (load) => ({
  ...(await load()),
  MAX_ELEMENTS: 1_280,
}));

function texts(): string {
  const all: string[] = [];
  const read = (instance: DirectInstance): void => {
    if (instance.text !== null) all.push(instance.text);
    instance.children.forEach(read);
  };
  latestFocusHost()?.roots().forEach(read);
  return all.join("\n");
}

const size = (instance: DirectInstance): number =>
  instance.children.reduce((sum, child) => sum + size(child), 1);
const mounted = (): number =>
  (latestFocusHost()?.roots() ?? []).reduce((sum, root) => sum + size(root), 0);

const rows = (count: number): ReactElement[] =>
  Array.from({ length: count }, (_, index) => h("span", { key: index }, `row ${index}`));

const text = (paragraphs: number, name = "Line"): string =>
  Array.from({ length: paragraphs }, (_, index) => `${name} ${index} is **bold**.`).join("\n\n");

const beside = (others: number, source: string): ReactElement =>
  h(
    "div",
    null,
    h("div", { key: "others" }, rows(others)),
    h(Markdown, { key: "text", source, streaming: true, copyable: false }),
  );

const message = (index: number, paragraphs: number): ReactElement =>
  h(
    "div",
    { key: index },
    h(Markdown, { source: text(paragraphs, `Message ${index} line`), copyable: false }),
  );

const chat = (
  first: number,
  last: number,
  wrap: (messages: ReactNode) => ReactNode,
): ReactElement =>
  h(
    "div",
    null,
    wrap(Array.from({ length: last - first }, (_, index) => message(first + index, 20))),
    h("p", { key: "status" }, `up to ${last}`),
  );

/** A text that has room again is drawn in a later frame. */
const shows = (line: string): Promise<void> =>
  vi.waitFor(() => expect(texts()).toContain(line), { timeout: 5_000 });

const CUT = /Lines shown|no room/u;

describe("a Markdown that was cut", () => {
  afterEach(unmountAll);

  it("shows all of its text once other content has gone", async () => {
    const view = await mount(beside(1_000, text(120)));
    expect(texts()).toMatch(CUT);
    await view.rerender(beside(900, text(120)));
    expect(texts()).toMatch(CUT);
    await view.rerender(beside(0, text(120)));
    await shows("Line 119 is");
    expect(texts()).not.toMatch(CUT);
  });

  it("goes on growing while it streams, as soon as there is room", async () => {
    const view = await mount(beside(1_000, text(40)));
    for (let lines = 50; lines <= 100; lines += 10) await view.rerender(beside(1_000, text(lines)));
    expect(texts()).toMatch(CUT);
    await view.rerender(beside(0, text(110)));
    await view.rerender(beside(0, text(120)));
    await shows("Line 119 is");
    expect(texts()).not.toMatch(CUT);
  });

  it("shows more when a part of the room gets free", async () => {
    const view = await mount(beside(700, text(1_000)));
    const before = mounted() - 700;
    await view.rerender(beside(200, text(1_000)));
    await vi.waitFor(() => expect(mounted() - 200).toBeGreaterThan(before + 300));
    expect(texts()).toMatch(CUT);
  });
});

describe("more messages than the app can hold", () => {
  afterEach(unmountAll);

  it.each([
    ["alone", (messages: ReactNode) => messages],
    [
      "in a boundary",
      (messages: ReactNode) => h(ErrorBoundary, { key: "chat", fallback: "all gone" }, messages),
    ],
  ])("show the last ones whole, %s", async (_name, wrap) => {
    const view = await mount(chat(0, 5, wrap));
    for (let last = 10; last <= 40; last += 5) {
      await view.rerender(chat(0, last, wrap));
      await shows(`Message ${last - 1} line 19 is`);
      expect(texts()).toContain(`up to ${last}`);
    }
    expect(texts()).not.toContain("all gone");
    expect(texts()).toContain("There is no room to show this text.");
    expect(mounted()).toBeLessThanOrEqual(LIMIT);

    // The old ones come back when the new ones go.
    await view.rerender(chat(0, 5, wrap));
    await shows("Message 0 line 19 is");
    expect(texts()).not.toMatch(CUT);
  });

  it("show the last ones when all are mounted at once", async () => {
    await mount(chat(0, 40, (messages) => messages));
    await shows("Message 39 line 19 is");
    expect(texts()).toContain("Message 38 line 19 is");
  });
});
