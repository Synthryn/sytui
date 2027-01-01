import { execFileSync } from "node:child_process";
import type * as FileSystem from "node:fs";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConsole } from "../../src/console/port.ts";
import { openAppConsole } from "../../src/console/start.ts";
import {
  command,
  fakeClock,
  fakePage,
  scratchPlace,
  type CommandResult,
  type FakeClock,
  type TestPlace,
} from "./start-support.ts";

/** The disk that fails: while the picture is written, or when it takes its place. */
const disk = vi.hoisted((): { fails: "write" | "rename" | null } => ({ fails: null }));

vi.mock("node:fs", async (load) => {
  const real = await load<typeof FileSystem>();
  return {
    ...real,
    writeFileSync: (...call: Parameters<typeof real.writeFileSync>): void => {
      if (disk.fails === "write" && typeof call[0] === "number") throw new Error("no space left");
      real.writeFileSync(...call);
    },
    renameSync: (...call: Parameters<typeof real.renameSync>): void => {
      if (disk.fails === "rename") throw new Error("no space left");
      real.renameSync(...call);
    },
  };
});

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>';

describe.skipIf(process.platform === "win32")("sytui screen", () => {
  let place: TestPlace;
  let clock: FakeClock;
  let app: AppConsole | null;
  let drawn: boolean;
  let files: string;

  beforeEach(async () => {
    clock = fakeClock();
    place = scratchPlace();
    files = mkdtempSync(join(tmpdir(), "sytui-con-out-"));
    drawn = true;
    disk.fails = null;
    app = await openAppConsole("orders", {
      place,
      clock,
      page: fakePage({
        screen: ({ svg }) =>
          drawn
            ? {
                v: 1,
                type: "screen",
                frame: "1",
                text: ["Orders  ", "", " 3 open"],
                svg: svg ? SVG : null,
              }
            : null,
      }),
    });
  });
  afterEach(() => {
    app?.close();
    place.remove();
    rmSync(files, { recursive: true });
  });

  const run = (...flags: string[]): Promise<CommandResult> =>
    command(place, clock, "screen", ...flags);

  it("prints the rows", async () => {
    expect(await run()).toEqual({ exit: 0, out: "Orders\n\n 3 open\n", notes: "" });
  });

  it("ends with 1 before the first frame", async () => {
    drawn = false;

    expect(await run()).toMatchObject({ exit: 1, out: "" });
  });

  it("writes the picture to its file, and not into the JSON line", async () => {
    const file = join(files, "page.svg");

    const { exit, out } = await run("--svg", file, "--json");

    expect(exit).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(SVG);
    expect(out).toContain('"svg":null');
  });

  it("replaces a file only with --force", async () => {
    const file = join(files, "page.svg");
    writeFileSync(file, "a longer text than the picture".repeat(10));

    const refused = await run("--svg", file);
    expect(refused.exit).toBe(2);
    expect(refused.notes).toContain("--force");
    expect(readFileSync(file, "utf8")).toContain("a longer text");

    expect((await run("--svg", file, "--force")).exit).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(SVG);
  });

  it("replaces a file without writing into it, which may be somebody else's", async () => {
    const file = join(files, "page.svg");
    const other = join(files, "other name");
    writeFileSync(other, "untouched");
    linkSync(other, file);

    expect((await run("--svg", file, "--force")).exit).toBe(0);

    expect(readFileSync(file, "utf8")).toBe(SVG);
    expect(readFileSync(other, "utf8")).toBe("untouched");
    expect(readdirSync(files).toSorted()).toEqual(["other name", "page.svg"]);
  });

  it.skipIf(process.platform === "win32")(
    "gives a picture the Unix mode of a private file",
    async () => {
      const file = join(files, "page.svg");
      writeFileSync(file, "open to all", { mode: 0o666 });

      expect((await run("--svg", file, "--force")).exit).toBe(0);

      expect(statSync(file).mode & 0o777).toBe(0o600);
    },
  );

  it.each(["write", "rename"] as const)(
    "leaves the old file and nothing else when the disk fails: %s",
    async (step) => {
      const file = join(files, "page.svg");
      writeFileSync(file, "the old one");
      disk.fails = step;

      const { exit, notes } = await run("--svg", file, "--force");

      expect(exit).toBe(2);
      expect(notes).toContain("no space left");
      expect(readdirSync(files)).toEqual(["page.svg"]);
      expect(readFileSync(file, "utf8")).toBe("the old one");
    },
  );

  it("leaves no half of a new file when the disk fails", async () => {
    disk.fails = "write";

    expect((await run("--svg", join(files, "page.svg"))).exit).toBe(2);

    expect(readdirSync(files)).toEqual([]);
  });

  it("does not replace a folder", async () => {
    const path = join(files, "page.svg");
    mkdirSync(path);

    const { exit, notes } = await run("--svg", path, "--force");

    expect(exit).toBe(2);
    expect(notes).toContain("is a link or no file");
    expect(statSync(path).isDirectory()).toBe(true);
  });

  it.skipIf(process.platform === "win32")("does not replace a pipe in a Unix folder", async () => {
    const path = join(files, "page.svg");
    execFileSync("mkfifo", [path]);

    expect((await run("--svg", path, "--force")).exit).toBe(2);
    expect(statSync(path).isFIFO()).toBe(true);
  });

  it.each([[[]], [["--force"]]])("does not write through a link with %j", async (flags) => {
    const victim = join(files, "victim");
    writeFileSync(victim, "untouched");
    const link = join(files, "page.svg");
    symlinkSync(victim, link);

    expect((await run("--svg", link, ...flags)).exit).toBe(2);
    expect(readFileSync(victim, "utf8")).toBe("untouched");
  });

  it("says why a picture cannot be written", async () => {
    const { exit, notes } = await run("--svg", join(files, "none", "page.svg"));

    expect(exit).toBe(2);
    expect(notes).toContain("cannot be written");
  });
});
