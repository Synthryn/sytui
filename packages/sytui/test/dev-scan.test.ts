import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { changedPaths, snapshotTree } from "../src/dev-scan.ts";

async function changed(directory: string, edit: () => void): Promise<boolean> {
  const before = await snapshotTree([directory]);
  edit();
  return changedPaths(before, await snapshotTree([directory])).length > 0;
}

describe("dev source snapshots", () => {
  const directories: string[] = [];
  afterEach(() => {
    for (const directory of directories.splice(0))
      rmSync(directory, { recursive: true, force: true });
  });

  function tree(): string {
    const directory = mkdtempSync(join(tmpdir(), "sytui-scan-"));
    directories.push(directory);
    mkdirSync(join(directory, "src"));
    writeFileSync(join(directory, "src", "a.ts"), "one");
    return directory;
  }

  it("sees a touched nested file whose content did not change", async () => {
    const directory = tree();
    // Set the time outright: a coarse filesystem clock can stamp two quick writes alike.
    expect(await changed(directory, () => utimesSync(join(directory, "src", "a.ts"), 0, 0))).toBe(
      true,
    );
  });

  it("sees a new file and a removed file", async () => {
    const directory = tree();
    expect(await changed(directory, () => writeFileSync(join(directory, "src", "b.ts"), "x"))).toBe(
      true,
    );
    expect(await changed(directory, () => rmSync(join(directory, "src", "a.ts")))).toBe(true);
  });

  it("ignores dependency, git and output directories and sees no change when idle", async () => {
    const directory = tree();
    for (const name of ["node_modules", ".git", ".sytui-dev", "dist", "coverage"])
      mkdirSync(join(directory, name));
    expect(
      await changed(directory, () => {
        for (const name of ["node_modules", ".git", ".sytui-dev", "dist", "coverage"])
          writeFileSync(join(directory, name, "f"), "x");
      }),
    ).toBe(false);
  });

  it("enters no linked directory, whether it leads back up or out of the project", async () => {
    const directory = tree();
    const outside = tree();
    symlinkSync(directory, join(directory, "src", "parent"), "junction");
    symlinkSync(outside, join(directory, "out"), "junction");
    expect([...(await snapshotTree([directory])).keys()]).toEqual([join(directory, "src", "a.ts")]);
    // A root that is itself a link is what the user named, so it is entered.
    expect([...(await snapshotTree([join(directory, "out")])).keys()]).toEqual([
      join(directory, "out", "src", "a.ts"),
    ]);
  });

  it("watches a single file root", async () => {
    const directory = tree();
    const file = join(directory, "src", "a.ts");
    const before = await snapshotTree([file]);
    writeFileSync(file, "longer content");
    expect(changedPaths(before, await snapshotTree([file]))).toEqual([file]);
  });
});
