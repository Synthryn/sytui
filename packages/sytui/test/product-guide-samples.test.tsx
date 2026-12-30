// The product guide's samples are what people copy, so each one runs, not only type-checks.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type FunctionComponent, type ReactElement } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { render } from "../src/testing.ts";
import { packageRoot, repoRoot } from "./support/paths.ts";

const frames: string[] = [];

async function draw(element: ReactElement): Promise<void> {
  const view = await render(element, { columns: 80, rows: 24 });
  try {
    frames.push(view.frame().trim());
  } finally {
    await view.unmount();
  }
}

// `run` needs a terminal, so a sample's app is drawn once on the testing screen instead.
vi.mock("@synthryn/sytui", async (original) => ({
  ...(await original<object>()),
  run: (element: ReactElement) => ({ waitUntilExit: () => draw(element) }),
}));

const guide = readFileSync(join(repoRoot, "docs/guides/product-guide.md"), "utf8");
const FRAGMENT = /<!-- docs-example: skip -->\s*$/u;
const blocks = [...guide.matchAll(/^```(tsx?)\n(.*?)^```$/gmsu)];
const whole = blocks.filter((block) => !FRAGMENT.test(guide.slice(0, block.index)));
const samples = whole.map((block) => ({
  line: guide.slice(0, block.index).split("\n").length + 1,
  language: block[1] ?? "tsx",
  source: block[2] ?? "",
}));

const isComponent = (value: unknown): value is FunctionComponent<typeof PROPS> =>
  typeof value === "function";

const exportsOf = (loaded: unknown): unknown[] =>
  typeof loaded === "object" && loaded !== null ? Object.values(loaded) : [];

/** Values for the props of a sample that only exports a component. */
const PROPS = {
  before: "a\n",
  after: "b\n",
  open: true,
  setOpen: () => undefined,
  run: () => undefined,
};

describe("product guide samples", () => {
  const directory = join(packageRoot, ".cache", `guide-samples-${String(process.pid)}`);
  beforeAll(() => mkdirSync(directory, { recursive: true }));
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it("are found", () => expect(samples.length).toBeGreaterThan(0));

  it.each(samples)("the sample at line $line runs", async ({ line, language, source }) => {
    const file = join(directory, `line-${String(line)}.${language}`);
    writeFileSync(file, source);
    frames.length = 0;
    const loaded: unknown = await import(file);
    const components = exportsOf(loaded).filter((value) => isComponent(value));
    for (const component of components) await draw(createElement(component, PROPS));

    // Each app it runs and each component it exports drew something.
    expect(frames).toHaveLength(Number(source.includes("await run(")) + components.length);
    expect(frames).not.toContain("");
  });
});
