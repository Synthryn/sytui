import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHostedApp } from "../src/react-app.ts";
import { logEvent } from "../src/logging.ts";
import { adaptPublicFailure } from "../src/error-boundary.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.tsx";

const directories: string[] = [];

function logFile(): string {
  const directory = mkdtempSync(join(tmpdir(), "sytui-diagnostics-"));
  directories.push(directory);
  const path = join(directory, "events.jsonl");
  vi.stubEnv("SYTUI_LOG", `trace,file=${path}`);
  return path;
}

describe("honest diagnostics", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
  });
  it("renders supported classes and logs each unsupported token once per element", async () => {
    const path = logFile();
    const output = new TestOutput();
    const app = createHostedApp({
      ...appOptions(new TestInput(), output),
      element: createElement(
        "view",
        { className: "flex items-center gap-2 p-1 unknown-class flex" },
        createElement("text", { text: "still renders" }),
      ),
    });
    try {
      await app.start();
      await app.invalidate();
      const lines = readFileSync(path, "utf8").trim().split("\n");
      const warnings = lines
        .filter((line) => line.includes(`"event":"sytui.style.unsupported"`))
        .map((line): unknown => JSON.parse(line));
      expect(warnings).toEqual([
        expect.objectContaining({
          level: "warn",
          token: "flex",
          element: "view",
          code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        }),
        expect.objectContaining({
          level: "warn",
          token: "unknown-class",
          element: "view",
          code: "SYTUI_STYLE_UNKNOWN_UTILITY",
        }),
      ]);
      const terminal = new TextDecoder().decode(Uint8Array.from(output.bytes));
      expect(terminal).toContain("still renders");
      expect(terminal).not.toContain("sytui.style.unsupported");
    } finally {
      await app.close();
    }
  });

  it("strict mode names the rejected token", async () => {
    logFile();
    const app = createHostedApp({
      ...appOptions(new TestInput(), new TestOutput()),
      strictUtilities: true,
      element: createElement("view", { className: "gap-2 unknown-class p-1" }),
    });
    try {
      await expect(app.start()).rejects.toThrow("unknown-class");
    } finally {
      await app.close();
    }
  });

  it("preserves callback messages and stacks while redacting credentials", () => {
    const path = logFile();
    const source = new ReferenceError("reactAriaHandler is not defined");
    const failure = adaptPublicFailure(source);
    expect(failure.message).toBe(source.message);
    expect(failure.stack).toContain("ReferenceError: reactAriaHandler is not defined");
    expect(readFileSync(path, "utf8")).toContain("reactAriaHandler is not defined");
    const sensitive = adaptPublicFailure(new Error("password=do-not-log"));
    expect(sensitive.message).toBe("<redacted>");
    expect(readFileSync(path, "utf8")).not.toContain("do-not-log");
  });

  it("filters disabled levels without creating a log file", () => {
    const path = logFile();
    vi.stubEnv("SYTUI_LOG", `warn,file=${path}`);
    logEvent("debug", "sytui.frame.commit", { layout_micros: 7 });
    expect(() => readFileSync(path)).toThrow("ENOENT");
    logEvent("warn", "sytui.style.unsupported", { token: "flex" });
    expect(readFileSync(path, "utf8")).toContain('"level":"warn"');
  });
});
