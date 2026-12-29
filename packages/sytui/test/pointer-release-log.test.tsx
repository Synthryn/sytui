import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h } from "react";
import { describe, expect, it, vi } from "vitest";
import { ColorArea, ColorThumb } from "../src/index.ts";
import { render } from "../src/testing.ts";

describe("a click on an element that handles the pointer itself", () => {
  it("is delivered without a route warning in the log", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sytui-release-log-"));
    const file = join(dir, "log.jsonl");
    vi.stubEnv("SYTUI_LOG", `warn,file=${file}`);
    const changes: string[] = [];
    const view = await render(
      h(
        ColorArea,
        {
          "aria-label": "area",
          defaultValue: "#ff0000",
          onChange: (color) => changes.push(String(color)),
        },
        h(ColorThumb),
      ),
      { columns: 40, rows: 16 },
    );
    try {
      await view.user.pointer({ column: 3, row: 2 });
      expect(changes.length).toBeGreaterThan(0);
      let log = "";
      try {
        log = readFileSync(file, "utf8");
      } catch {
        // Nothing was logged.
      }
      expect(log).not.toContain("sytui.native.route-rejected");
    } finally {
      await view.unmount();
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
