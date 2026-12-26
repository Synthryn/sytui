import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeRuntimeAssets } from "../src/bundler.ts";

describe("writeRuntimeAssets", () => {
  let directory: string | undefined;

  afterEach(async () => {
    if (directory !== undefined) await rm(directory, { recursive: true, force: true });
  });

  it("writes the package and its transitive dependencies", async () => {
    directory = await mkdtemp(join(tmpdir(), "sytui-assets-"));
    writeRuntimeAssets(directory);
    // `scheduler` is a dependency of a dependency.
    for (const name of ["@synthryn/sytui", "react", "react-reconciler", "scheduler"]) {
      expect(existsSync(join(directory, "node_modules", name, "package.json"))).toBe(true);
    }
  });

  it("refuses to write into an installed project", async () => {
    const project = await mkdtemp(join(tmpdir(), "sytui-assets-"));
    directory = project;
    await mkdir(join(project, "node_modules"));
    await writeFile(join(project, "node_modules/.modules.yaml"), "");
    expect(() => writeRuntimeAssets(project)).toThrow("installed project");
  });
});
