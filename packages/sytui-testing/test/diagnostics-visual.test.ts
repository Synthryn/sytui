import { describe, expect, it } from "vitest";
import { View } from "@sytui/jsx";
import { Text } from "@sytui/ui";

import { createVisualInspector, renderComponent, type ScenarioRunnerResult } from "../src/index.ts";

describe("development visual diagnostics", () => {
  it("copies scene, layout, paint, focus, hit, and queue state", () => {
    const renderer = renderComponent(
      () =>
        View({
          children: "safe text",
          id: 7n,
          semantics: { name: "save", role: "button" },
          style: { paint: { background: "blue", foreground: "white" } },
        }),
      { viewport: { columns: 24, rows: 6 } },
    );
    const inspector = requireSuccess(
      createVisualInspector(renderer.output, {
        colorDepth: "truecolor",
        queue: {
          capacity: 16,
          pendingEvents: 2,
          pendingInputEvents: 1,
          pendingOutputBytes: 32,
          wakeCount: 4,
        },
      }),
    );
    const snapshot = inspector.snapshot();

    expect(snapshot.schema).toBe("sytui.visual-inspector:0.1");
    expect(snapshot.authority).toBe("diagnostic-only");
    expect(snapshot.scene.nodeCount).toBeGreaterThan(0);
    expect(snapshot.layout.placementCount).toBeGreaterThan(0);
    expect(snapshot.paint.spanCount).toBeGreaterThan(0);
    expect(snapshot.focus.focusOrder).toBeInstanceOf(Array);
    expect(snapshot.hit.regionCount).toBeGreaterThan(0);
    expect(snapshot.queue).toMatchObject({
      available: true,
      pendingEvents: 2,
      pendingOutputBytes: 32,
    });
    expect(snapshot.warnings.map((warning) => warning.code)).toContain("queue-backlog");
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.scene.nodes)).toBe(true);
    expect(inspector.snapshot()).toBe(snapshot);
    expect(renderer.dispose().ok).toBe(true);
  });

  it("captures deterministic text, ANSI, and bounded PNG previews", () => {
    const renderer = renderComponent(
      () =>
        View({
          children: Text({
            style: { paint: { background: "blue", emphasis: ["bold"], foreground: "red" } },
            text: "capture me",
          }),
          id: 3n,
        }),
      { viewport: { columns: 16, rows: 4 }, styleEnvironment: { noColor: false } },
    );
    const inspector = requireSuccess(createVisualInspector(renderer.output));

    expect(inspector.captureText()).toContain("capture me");
    expect(inspector.captureText()).toBe(inspector.captureText());
    const ansi = inspector.captureAnsi();
    expect(ansi).not.toBe(inspector.captureText());
    expect(ansi.charCodeAt(0)).toBe(27);
    expect(ansi).toContain("c");
    expect(ansi).toBe(new TextDecoder().decode(renderer.native.output));

    const first = requireSuccess(inspector.capturePng());
    const second = requireSuccess(inspector.capturePng());
    expect(first).toEqual(second);
    expect(first.mimeType).toBe("image/png");
    expect(first.base64).toMatch(/^[A-Za-z0-9+/]+=*$/u);
    const bytes = Buffer.from(first.base64, "base64");
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(bytes.readUInt32BE(8)).toBe(13);
    expect([...bytes.subarray(24, 29)]).toEqual([8, 6, 0, 0, 0]);
    expect(bytes.readUInt32BE(16)).toBe(first.width);
    expect(bytes.readUInt32BE(20)).toBe(first.height);
    expect(renderer.dispose().ok).toBe(true);
  });

  it("keeps sensitive owners redacted when the policy opts out", () => {
    const renderer = renderComponent(
      () =>
        View({
          children: "password=hunter2",
          id: 11n,
          semantics: { name: "password=hunter2", role: "status", sensitive: true },
        }),
      { viewport: { columns: 24, rows: 4 } },
    );
    const inspector = requireSuccess(
      createVisualInspector(renderer.output, { colorDepth: "ansi16", noColor: false }),
    );
    const optOutInspector = requireSuccess(
      createVisualInspector(renderer.output, {
        colorDepth: "ansi16",
        noColor: false,
        redactSensitive: false,
      }),
    );
    const snapshot = inspector.snapshot();
    const optOutSnapshot = optOutInspector.snapshot();
    const text = inspector.captureText();
    const optOutText = optOutInspector.captureText();
    const ansi = inspector.captureAnsi();
    const optOutAnsi = optOutInspector.captureAnsi();
    const png = requireSuccess(inspector.capturePng());
    const optOutPng = requireSuccess(optOutInspector.capturePng());

    expect(JSON.stringify(snapshot)).not.toContain("hunter2");
    expect(JSON.stringify(optOutSnapshot)).not.toContain("hunter2");
    expect(optOutSnapshot).toEqual(snapshot);
    expect(text).not.toContain("hunter2");
    expect(optOutText).not.toContain("hunter2");
    expect(optOutText).toBe(text);
    expect(ansi).not.toContain("hunter2");
    expect(optOutAnsi).not.toContain("hunter2");
    expect(optOutAnsi).toBe(ansi);
    expect(JSON.stringify(png)).not.toContain("hunter2");
    expect(JSON.stringify(optOutPng)).not.toContain("hunter2");
    expect(optOutPng).toEqual(png);
    expect(snapshot.redacted).toBe(true);
    expect(optOutSnapshot.redacted).toBe(true);
    expect(png.redacted).toBe(true);
    expect(optOutPng.redacted).toBe(true);
    expect(snapshot.warnings.map((warning) => warning.code)).toContain("queue-unavailable");
    expect(snapshot.scene.nodes.some((node) => node.sensitive)).toBe(true);
    expect(renderer.dispose().ok).toBe(true);
  });

  it("rejects malformed options without granting inspection authority", () => {
    const renderer = renderComponent(() => View({ children: "safe" }));
    const result = createVisualInspector(renderer.output, { maxEntries: 0 });
    expect(result).toMatchObject({ ok: false, error: { code: "SYTUI_DIAGNOSTIC_INVALID" } });
    expect(renderer.dispose().ok).toBe(true);
  });
});

function requireSuccess<Value>(result: ScenarioRunnerResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected failure: ${result.error.code}`);
  return result.value;
}
