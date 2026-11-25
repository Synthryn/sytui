import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { snapshotsDiffer, snapshotTree } from "../src/dev-scan.ts";

async function changed(directory: string, edit: () => void): Promise<boolean> {
  const before = await snapshotTree([directory]);
  edit();
  return snapshotsDiffer(before, await snapshotTree([directory]));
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

  it("sees an edit to a nested file even when the content is identical", async () => {
    const directory = tree();
    expect(
      await changed(directory, () => writeFileSync(join(directory, "src", "a.ts"), "one")),
    ).toBe(true);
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
    for (const name of ["node_modules", ".git", ".sytui-dev"]) mkdirSync(join(directory, name));
    expect(
      await changed(directory, () => {
        for (const name of ["node_modules", ".git", ".sytui-dev"])
          writeFileSync(join(directory, name, "f"), "x");
      }),
    ).toBe(false);
  });

  it("watches a single file root", async () => {
    const directory = tree();
    const file = join(directory, "src", "a.ts");
    const before = await snapshotTree([file]);
    writeFileSync(file, "longer content");
    expect(snapshotsDiffer(before, await snapshotTree([file]))).toBe(true);
  });
});
