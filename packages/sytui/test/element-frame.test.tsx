import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../src/components/error-boundary/index.ts";
import { Markdown } from "../src/components/markdown/index.ts";
import { latestFocusHost, type DirectInstance } from "../src/react/index.ts";
import { mount, unmountAll } from "./components/support.ts";
import { createHarness, decode } from "./react/direct-helpers.ts";

const KIB = 1024;

vi.mock(import("../src/react/host-props.ts"), async (load) => ({
  ...(await load()),
  MAX_FRAME_BYTES: (1_024 + 200) * 1_024,
}));

const texts = (name: string, kib: number): ReactElement[] =>
  Array.from({ length: kib }, (_, index) => h("span", { key: index }, name.repeat(KIB)));

const page = (kib: number): ReactElement =>
  h(
    "div",
    null,
    h("div", { key: "a" }, texts("a", 120)),
    h(
      ErrorBoundary,
      { key: "b", fallback: (error: unknown) => `failed: ${String(error)}`, resetKeys: [kib] },
      texts("b", kib),
    ),
  );

function shown(): string {
  const all: string[] = [];
  const read = (instance: DirectInstance): void => {
    if (instance.text !== null) all.push(instance.text);
    instance.children.forEach(read);
  };
  latestFocusHost()?.roots().forEach(read);
  return all.join("\n");
}

describe("content that one frame cannot carry", () => {
  afterEach(unmountAll);

  it("comes in several frames when it is Markdown", async () => {
    const source = Array.from({ length: 1_000 }, (_, at) => `Line ${at} is **bold**.`).join("\n\n");
    await mount(h(Markdown, { source, copyable: false }));
    await vi.waitFor(() => expect(shown()).toContain("Line 999 is"), { timeout: 20_000 });
    expect(shown()).not.toContain("Lines shown");
  });

  it("is refused while an earlier part has not left, and says so", () => {
    const harness = createHarness();
    const { root } = harness;
    root.render(page(0));
    const first = root.take();
    root.render(page(90));
    const refused = harness.lines(root.take()).join("\n");
    expect(refused).toMatch(/exceeds \d+ bytes of new content in one frame/u);
    expect(refused).toContain("still waits for the terminal");

    root.sent();
    root.render(page(91));
    expect(harness.lines(root.take()).join("\n")).toContain("b".repeat(KIB));

    root.sent();
    root.returned(decode(first).slice(0, -1));
    root.render(page(92));
    root.render(page(190));
    expect(harness.lines(root.take()).join("\n")).toContain("still waits for the terminal");
  });
});
