import { describe, expect, it } from "vitest";
import { render } from "../src/testing.ts";

const BOX = "border border-border rounded w-12 h-5";
const RULE = "border-t border-border w-12";
const UNICODE_BOX = /[┌┐└┘─│]/u;

async function frameOf(
  tree: React.ReactNode,
  styleEnvironment?: { readonly ascii: true },
) {
  const view = await render(tree, {
    columns: 20,
    rows: 8,
    ...(styleEnvironment === undefined ? {} : { styleEnvironment }),
  });
  return view.frame();
}

function expectAsciiLines(frame: string): void {
  expect(frame).not.toMatch(/\P{ASCII}/u);
  expect(frame).toContain("-");
  expect(frame).toContain("|");
  expect(frame).not.toContain("+");
  expect(frame).toMatch(/\.-+\./u);
  expect(frame).toMatch(/'-+'/u);
}

describe("ASCII glyph profile through the JSX route", () => {
  it.each([
    [
      "own style",
      <div key="a" className={BOX} style={{ glyphProfile: "ascii" }} />,
    ],
    ["own class", <div key="b" className={`${BOX} [glyph-profile:ascii]`} />],
    [
      "ancestor style",
      <div key="c" style={{ glyphProfile: "ascii" }}>
        <div className={BOX} />
      </div>,
    ],
    [
      "ancestor class",
      <div key="d" className="[glyph-profile:ascii]">
        <div className={BOX} />
      </div>,
    ],
  ])("draws a border with ASCII from %s", async (_name, tree) => {
    expectAsciiLines(await frameOf(tree));
  });

  it("draws hairline rules with ASCII under an ascii ancestor", async () => {
    const frame = await frameOf(
      <div style={{ glyphProfile: "ascii" }}>
        <div className={RULE} />
      </div>,
    );
    expect(frame).toMatch(/-{6,}/u);
    expect(frame).not.toMatch(/\P{ASCII}/u);
    expect(frame).not.toContain("+");
  });

  it("draws ASCII borders and rules from the ascii style environment", async () => {
    const tree = (
      <div>
        <div className={BOX} />
        <div className={RULE} />
      </div>
    );
    const frame = await frameOf(tree, { ascii: true });
    expectAsciiLines(frame);
  });

  it("keeps Unicode borders and rules by default", async () => {
    const frame = await frameOf(
      <div>
        <div className={BOX} />
        <div className={RULE} />
      </div>,
    );
    expect(frame).toMatch(UNICODE_BOX);
    expect(frame).not.toContain("|");
  });
});
