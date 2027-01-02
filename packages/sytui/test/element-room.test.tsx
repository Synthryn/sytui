import { createElement as h, Suspense, use, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../src/components/error-boundary/index.ts";
import { Markdown } from "../src/components/markdown/index.ts";
import { latestFocusHost, type DirectInstance } from "../src/react/index.ts";
import { weigh } from "../src/react/direct/fiber.ts";
import { mount, unmountAll } from "./components/support.ts";
import { createHarness } from "./react/direct-helpers.ts";

/** How often one render may add up the whole tree. */
const WALKS = 4;

vi.mock(import("../src/react/host-props.ts"), async (load) => ({
  ...(await load()),
  MAX_ELEMENTS: 1_280,
}));
vi.mock(import("../src/react/direct/fiber.ts"), async (load) => {
  const real = await load();
  return { ...real, weigh: vi.fn<typeof real.weigh>(real.weigh) };
});

const walks = (): number => vi.mocked(weigh).mock.calls.length;

const size = (instance: DirectInstance): number =>
  instance.children.reduce((sum, child) => sum + size(child), 1);
const mounted = (): number =>
  (latestFocusHost()?.roots() ?? []).reduce((sum, root) => sum + size(root), 0);

function texts(): string {
  const all: string[] = [];
  const read = (instance: DirectInstance): void => {
    if (instance.text !== null) all.push(instance.text);
    instance.children.forEach(read);
  };
  latestFocusHost()?.roots().forEach(read);
  return all.join("\n");
}

const rows = (count: number, name: string): ReactElement[] =>
  Array.from({ length: count }, (_, index) => h("span", { key: `${name} ${index}` }, name));

const never = new Promise<never>(() => undefined);
function Waits(): ReactNode {
  return use(never);
}
function Breaks(): ReactNode {
  throw new Error("broken");
}

const failed = (error: unknown): string => `failed: ${String(error)}`;

function seeded(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

/** 11 parts of 100 rows, each new, changed, waiting, broken or left as it is. */
function parts(random: () => number, step: number): ReactElement {
  const pick = <Value,>(values: readonly Value[]): Value | undefined =>
    values[Math.floor(random() * values.length)];
  return h(
    "div",
    null,
    Array.from({ length: 11 }, (_, part) => {
      const end = pick([null, null, null, h(Waits, { key: "end" }), h(Breaks, { key: "end" })]);
      const name = pick([`${part}`, `${part} in ${step}`]) ?? "";
      const inside = pick([
        [...rows(90, name), end],
        [h("div", { key: name }, rows(80, name), end)],
        [h("div", { key: "same" }, h("p", null, rows(40, name)), rows(40, name), end)],
      ]);
      const key = pick([part, `${part} in ${step}`]);
      return h(
        ErrorBoundary,
        { key, fallback: failed, resetKeys: [step] },
        h(Suspense, { fallback: h("p", null, "waits") }, inside),
      );
    }),
  );
}

const boxes = (round: number): ReactElement[] =>
  Array.from({ length: 30 }, (_, box) => h("div", { key: box }, rows(39, `${round}`)));

const cards = (count: number, round: number): ReactElement[] =>
  Array.from({ length: count }, (_, card) =>
    h(ErrorBoundary, { key: card, fallback: null, resetKeys: [round] }, rows(10, `${round}`)),
  );

const message = (index: number, paragraphs: number): ReactElement =>
  h(Markdown, {
    key: index,
    copyable: false,
    source: Array.from({ length: paragraphs }, (_, at) => `Text ${index}.${at}.`).join("\n\n"),
  });

/** A part that breaks after `broken` rows, before two boxes. */
const emptied = (broken: number, first: number, second: number): ReactElement =>
  h(
    "div",
    null,
    h(
      ErrorBoundary,
      { key: broken, fallback: "gone" },
      rows(broken, "broken"),
      broken > 0 ? h(Breaks) : null,
    ),
    h("div", { key: "first" }, rows(first, "first")),
    h("div", { key: "second" }, rows(second, "second")),
  );

describe("content close to the limit of elements", () => {
  beforeEach(() => void vi.mocked(weigh).mockClear());
  afterEach(unmountAll);

  it("is never refused for what an update takes away or throws away", () => {
    for (let seed = 1; seed <= 8; seed += 1) {
      const random = seeded(seed);
      const harness = createHarness();
      for (let step = 0; step <= 12; step += 1) {
        harness.root.render(parts(random, step));
        expect(harness.lines(harness.take()).join("\n")).not.toContain("exceeds");
      }
      expect(harness.errors).toEqual([]);
      harness.root.unmount();
    }
  });

  it("is not refused for a box that is emptied while another is filled", () => {
    const harness = createHarness();
    harness.root.render(emptied(0, 500, 0));
    harness.take();
    harness.root.render(emptied(700, 0, 900));
    expect(harness.errors).toEqual([]);
    expect(harness.lines(harness.take()).join("\n")).toContain('"gone"');
  });

  it("is counted in few walks when every row of many boxes is replaced", async () => {
    const view = await mount(h("div", null, boxes(0)));
    for (let round = 1; round <= 3; round += 1) {
      vi.mocked(weigh).mockClear();
      await view.rerender(h("div", null, boxes(round)));
      expect(mounted()).toBeGreaterThan(1_200);
      expect(walks()).toBeLessThanOrEqual(WALKS);
    }
  });

  it("is counted in few walks when many boundaries have no room", async () => {
    const view = await mount(h("div", null, cards(300, 0)));
    expect(texts()).toContain("0");
    expect(walks()).toBeLessThanOrEqual(WALKS);
    vi.mocked(weigh).mockClear();
    await view.rerender(h("div", null, cards(300, 1)));
    expect(walks()).toBeLessThanOrEqual(WALKS * 2);
  });

  it("is counted in few walks when many texts have no room", async () => {
    await mount(
      h(
        "div",
        null,
        Array.from({ length: 60 }, (_, at) => message(at, 20)),
      ),
    );
    expect(texts()).toContain("Text 59.19.");
    expect(walks()).toBeLessThanOrEqual(WALKS * 4);
  });
});
