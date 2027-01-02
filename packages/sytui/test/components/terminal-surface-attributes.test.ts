import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { TerminalSurface } from "../../src/components/index.ts";
import { render, waitFor, type RenderResult } from "../../src/testing.ts";

let mounted: RenderResult | null = null;

async function printed(script: string, renderer: "cell" | "kitty"): Promise<RenderResult> {
  const app = await render(
    h(TerminalSurface, {
      command: "sh",
      args: ["-c", `${script}; echo; echo done; read x`],
      columns: 24,
      rows: 4,
    }),
    { columns: 30, rows: 6, renderer, styleEnvironment: { colorDepth: "truecolor" } },
  );
  mounted = app;
  await waitFor(() => expect(app.frame()).toContain("done"));
  return app;
}

describe.each(["cell", "kitty"] as const)("text attributes of a pane, on the %s route", (route) => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("draws concealed text as blanks in the background of its cells", async () => {
    const app = await printed("printf 'key=\\033[41m\\033[8mhunter2\\033[28m<\\033[0m'", route);
    expect(app.frame()).not.toContain("hunter2");
    const row = app.frame().split("\n");
    const top = row.findIndex((line) => line.includes("key="));
    const start = String(row[top]).indexOf("key=") + 4;
    expect(String(row[top]).slice(start, start + 8)).toBe("       <");
    const shown = app.cellAt(start + 7, top).background;
    expect(shown).not.toBeNull();
    expect(app.cellAt(start, top).background).toEqual(shown);
    expect(app.cellAt(start + 6, top).background).toEqual(shown);
  });
});
