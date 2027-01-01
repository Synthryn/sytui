import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createTimingSource } from "../../src/console/timing.ts";
import { FrameProfiler } from "../../src/profile/index.ts";

describe("the log folder", () => {
  // It is made once in a process, so this is the only test of its file.
  it("is made for a profile that writes, not for a console that watches", () => {
    const home = mkdtempSync(join(tmpdir(), "sytui-home-"));
    onTestFinished(() => rmSync(home, { recursive: true }));
    vi.stubEnv("XDG_STATE_HOME", home);
    vi.stubEnv("SYTUI_LOG", "");
    onTestFinished(() => void vi.unstubAllEnvs());
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    onTestFinished(() => stderr.mockRestore());
    const watching = createTimingSource().profile(null);

    const watched = new FrameProfiler(watching);
    watched.published([], 0);
    watched.finish();
    expect(existsSync(join(home, "sytui"))).toBe(false);

    new FrameProfiler({ ...watching, observedOnly: false }).finish();
    expect(existsSync(join(home, "sytui", `sytui-${process.pid}.jsonl`))).toBe(true);
  });
});
