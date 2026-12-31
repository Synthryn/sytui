/** @jsxImportSource @synthryn/sytui */
import { describe, expect, it } from "vitest";
import { run, ThemeProvider } from "../src/index.ts";
import { render } from "../src/testing.ts";
import { eventually } from "./support/eventually.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";

const boxed = (label: string) => (
  <div className="p-1">
    <span>{label}</span>
  </div>
);

const themed = (theme: string) =>
  render(boxed("dense"), { columns: 20, rows: 8, tailwind: { theme } });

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

  it("names a misspelt --density instead of keeping the default in silence", async () => {
    await expect(
      render(
        <ThemeProvider theme={{ "--density": "neerest" }}>
          <div />
        </ThemeProvider>,
      ),
    ).rejects.toThrow(/--density/u);
  });

  it.each([":root { --density: nearst }", "@theme { --density: nearst }"])(
    "refuses a misspelt --density in tailwind.theme with the allowed values (%s)",
    async (theme) => {
      await expect(themed(theme)).rejects.toThrow(/"nearst" is not "floor", "nearest" or "up"/u);
    },
  );

  it("takes --density from @theme, and :root before it", async () => {
    const mapped = await themed("@theme { --density: floor }");
    expect(mapped.frame().indexOf("dense")).toBe(0);
    await mapped.unmount();
    const root = await themed("@theme { --density: floor } :root { --density: up }");
    expect(root.frame().split("\n")[1]?.indexOf("dense")).toBe(1);
    await root.unmount();
  });

  it("starts an app that sets the density on run()", async () => {
    const output = new TestOutput();
    const { source: _ignored, ...options } = appOptions(new TestInput(), output);
    const app = run(boxed("dense"), {
      ...options,
      density: "floor",
    });
    await eventually(() => expect(Buffer.from(output.bytes).toString()).toContain("dense"));
    app.exit();
    await app.waitUntilExit();
  });
});
