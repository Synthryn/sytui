import { afterEach, describe, expect, it, vi } from "vitest";

const platform = Object.getOwnPropertyDescriptor(process, "platform");

describe("process report", () => {
  afterEach(() => {
    if (platform !== undefined) Object.defineProperty(process, "platform", platform);
    vi.restoreAllMocks();
    vi.resetModules();
  });

  // The report costs about 10 ms of every start on Linux.
  it("is made once for the choice of the libc and the check of its version", async () => {
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    const report = vi
      .spyOn(process.report, "getReport")
      .mockReturnValue({ header: { glibcVersionRuntime: "2.17" } });
    vi.resetModules();
    const { currentPlatformSelection } = await import("../../src/host/native-artifact.ts");
    const { assertGlibcRuntimeSupported } = await import("../../src/host/native-glibc.ts");

    expect(currentPlatformSelection().libc).toBe("gnu");
    const cell = { id: "linux-x64-gnu", libc: "gnu" };
    expect(() =>
      assertGlibcRuntimeSupported(
        cell,
        { cell: cell.id, glibc: { baseline: "2.28" } },
        "addon.node",
        (_code, message) => new Error(message),
      ),
    ).toThrow("host GLIBC_2.17 is older than the supported GLIBC_2.28 baseline");
    expect(report).toHaveBeenCalledTimes(1);
  });
});
