import type * as FileSystem from "node:fs";
import type * as Terminal from "node:tty";
import { ReadStream } from "node:tty";
import { afterEach, describe, expect, it, vi } from "vitest";
import { onProcessTerminal } from "../../src/host/process-terminal.ts";

/** The device behind each descriptor; one that is missing here is no terminal. */
const devices = vi.hoisted(() => new Map<number, number>());
const CONTROLLING = 1280;
const OWN = 34_817;
const OTHER = 34_820;

vi.mock("node:fs", async (original) => ({
  ...(await original<typeof FileSystem>()),
  fstatSync: (fd: number) => ({ rdev: devices.get(fd) }),
  statSync: () => ({ rdev: CONTROLLING }),
}));
vi.mock("node:tty", async (original) => ({
  ...(await original<typeof Terminal>()),
  isatty: (fd: number) => devices.has(fd),
  ReadStream: vi.fn<() => void>(),
}));

const at = (platform: NodeJS.Platform): void => {
  vi.spyOn(process, "platform", "get").mockReturnValue(platform);
};
const both = (fd?: number) => ({ input: { fd }, output: { fd } });
/** As `ReadStream` and `WriteStream` of `node:tty`, which have no `fd` of their own. */
const handles = (fd: number) => ({ input: { _handle: { fd } }, output: { _handle: { fd } } });

describe("the terminal of the process", () => {
  afterEach(() => {
    devices.clear();
    vi.restoreAllMocks();
  });

  it("is known by its device", () => {
    at("linux");
    devices.set(2, OWN).set(20, CONTROLLING).set(21, OWN).set(22, OTHER);
    expect(onProcessTerminal(both(20))).toBe(true);
    expect(onProcessTerminal(both(21))).toBe(true);
    expect(onProcessTerminal(both(22))).toBe(false);
    expect(onProcessTerminal(handles(20))).toBe(true);
    expect(onProcessTerminal(handles(22))).toBe(false);
  });

  it("is not a file, a channel or a wrapper without a descriptor", () => {
    at("linux");
    devices.set(2, OWN);
    expect(onProcessTerminal(both(20))).toBe(false);
    expect(onProcessTerminal(both())).toBe(false);
    expect(onProcessTerminal({ input: {}, output: {} })).toBe(false);
  });

  it("is another one where the app says so", () => {
    at("linux");
    devices.set(20, CONTROLLING);
    expect(onProcessTerminal({ ...both(20), remote: true })).toBe(false);
    expect(onProcessTerminal({ ...both(20), environment: { remote: true } })).toBe(false);
  });

  it("is every console handle on Windows", () => {
    at("win32");
    devices.set(20, 0);
    expect(onProcessTerminal(both(20))).toBe(true);
    expect(onProcessTerminal(both(21))).toBe(false);
    expect(onProcessTerminal({ input: new ReadStream(-1), output: {} })).toBe(true);
  });
});
