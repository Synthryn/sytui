/** @jsxImportSource @synthryn/sytui */
import { describe, expect, it } from "vitest";
import { ThemeProvider } from "../src/index.ts";
import { render } from "../src/testing.ts";

const boxed = (label: string) => (
  <div className="p-1">
    <span>{label}</span>
  </div>
);

describe("density", () => {
  it("rounds the padding of a subtree down and leaves the rest of the screen alone", async () => {
    const view = await render(
      <div>
        <ThemeProvider theme={{ "--density": "floor" }}>{boxed("dense")}</ThemeProvider>
        {boxed("plain")}
      </div>,
      { columns: 20, rows: 8 },
    );
    const lines = view.frame().split("\n");
    expect(lines[0]?.indexOf("dense")).toBe(0);
    expect(lines[2]?.indexOf("plain")).toBe(1);
    await view.unmount();
  });
});
