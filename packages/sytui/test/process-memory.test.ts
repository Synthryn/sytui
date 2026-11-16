import { beforeEach, describe, expect, it, vi } from "vitest";

const setFlagsFromString = vi.fn<(flags: string) => void>();
vi.mock("node:v8", () => ({ setFlagsFromString }));

describe("tuneHeapForApp", () => {
  beforeEach(() => {
    vi.resetModules();
    setFlagsFromString.mockClear();
  });

  it("limits old-space growth once per process", async () => {
    const { APP_HEAP_GROWING_PERCENT, tuneHeapForApp } = await import("../src/process-memory.ts");

    tuneHeapForApp();
    tuneHeapForApp();

    expect(setFlagsFromString).toHaveBeenCalledExactlyOnceWith(
      `--heap-growing-percent=${String(APP_HEAP_GROWING_PERCENT)}`,
    );
  });

  it("leaves a heap policy chosen on the node command line alone", async () => {
    const execArgv = vi
      .spyOn(process, "execArgv", "get")
      .mockReturnValue(["--heap-growing-percent=80"]);
    const { tuneHeapForApp } = await import("../src/process-memory.ts");

    tuneHeapForApp();

    expect(setFlagsFromString).not.toHaveBeenCalled();
    execArgv.mockRestore();
  });

  it("does not touch V8 flags under Bun, where setFlagsFromString throws", async () => {
    const versions = vi
      .spyOn(process, "versions", "get")
      .mockReturnValue({ ...process.versions, bun: "1.3.14" });
    const { tuneHeapForApp } = await import("../src/process-memory.ts");

    expect(() => tuneHeapForApp()).not.toThrow();

    expect(setFlagsFromString).not.toHaveBeenCalled();
    versions.mockRestore();
  });
});
