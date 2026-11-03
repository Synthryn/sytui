import { describe, expect, it } from "vitest";
import { captureFrameText, testRender, type ComponentTestRenderer } from "@sytui/testing";
import { createShowcaseModel, SHOWCASE_THEME, type ShowcaseModel } from "../src/index.ts";

function withDashboard<T>(
  viewport: { readonly columns: number; readonly rows: number },
  body: (renderer: ComponentTestRenderer, model: ShowcaseModel) => Promise<T> | T,
): Promise<T> {
  const model = createShowcaseModel();
  const renderer = testRender(model.source, {
    viewport,
    actions: model.actions,
    theme: SHOWCASE_THEME,
  });
  return Promise.resolve(body(renderer, model)).finally(() => {
    expect(renderer.dispose().ok).toBe(true);
    model.dispose();
  });
}

describe("showcase release dashboard", () => {
  it("keeps every tile, label and fallback readable on the cell route at 120 and 80 columns", async () => {
    const expectations = [
      {
        viewport: { columns: 120, rows: 44 },
        text: [
          "Release 2.4",
          "Rolling out to 68% of regions",
          "Roll back",
          "p95 latency",
          "▲ 12% this week",
          "Throughput — this week — last week",
          "this week 22 -> 61 req/s x100",
          "[ horizon art ]",
          "hover or Tab to focus",
        ],
      },
      {
        viewport: { columns: 80, rows: 44 },
        text: [
          "Release 2.4",
          "Rolling out: 68%",
          "Undo",
          "Latency",
          "▲ 12% wk",
          "Throughput",
          "now 22 -> 61",
          "[ art ]",
          "hover or Tab",
        ],
      },
    ];
    for (const { viewport, text } of expectations) {
      await withDashboard(viewport, (renderer) => {
        const frame = captureFrameText(renderer.frame);
        for (const expected of text)
          expect(frame, `${String(viewport.columns)}: ${expected}`).toContain(expected);
        // The canvas fallback is the sparkline, so the chart is not blank on cells.
        expect(frame).toContain("▁▂▂▃▃▄▄▅▅▆▆█");
      });
    }
  });

  it("exposes the dashboard through semantics at both widths and omits it when narrow", async () => {
    await withDashboard({ columns: 120, rows: 44 }, (renderer) => {
      expect(renderer.screen.getByRole("region", { name: "release dashboard" })).toBeDefined();
      expect(renderer.screen.getByRole("region", { name: "Deploys card" })).toBeDefined();
      expect(renderer.screen.getByRole("region", { name: "throughput card" })).toBeDefined();
      expect(renderer.screen.getByRole("button", { name: "Roll back" })).toBeDefined();
      expect(
        renderer.screen.getByRole("region", {
          name: "Throughput climbed from 22 to 61 hundred requests per second over twelve samples",
        }),
      ).toBeDefined();
      expect(
        renderer.screen.getByRole("region", { name: "Violet horizon with a setting sun" }),
      ).toBeDefined();
    });
    await withDashboard({ columns: 60, rows: 30 }, (renderer) => {
      expect(renderer.screen.queryByRole("region", { name: "release dashboard" })).toBeNull();
    });
  });

  it("routes the hero buttons through the shared actions and repaints the progress copy", async () => {
    await withDashboard({ columns: 120, rows: 44 }, async (renderer, model) => {
      expect(model.source.getSnapshot().progress).toBe(68);
      const deploy = renderer.screen.getByRole("button", { name: "Deploy" });
      expect((await renderer.user.clickTarget(deploy)).ok).toBe(true);
      await renderer.user.idle();
      expect(model.source.getSnapshot().progress).toBe(73);
      const frame = captureFrameText(renderer.frame);
      expect(frame).toContain("Rolling out to 73% of regions");
      expect(frame).toContain("27% pending");
      expect(frame).toContain("73%");

      const review = renderer.screen.getByRole("button", { name: "Review" });
      expect((await renderer.user.clickTarget(review)).ok).toBe(true);
      await renderer.user.idle();
      expect(model.source.getSnapshot().dialogOpen).toBe(true);
    });
  });
});
