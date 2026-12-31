import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { packShowcase, showcaseProbe } from "../../scripts/release/npm-stage.mjs";

const SHOWCASE = resolve(import.meta.dirname, "..");

// Only the tarball's own files: a file the showcase reads and npm does not pack is missing here.
void test("the packed showcase holds every file it reads while running", (context) => {
  const work = mkdtempSync(join(tmpdir(), "sytui-showcase-files-"));
  context.after(() => rmSync(work, { force: true, recursive: true }));
  packShowcase(work);
  const [tarball] = readdirSync(work);
  execFileSync("tar", ["-xzf", tarball], { cwd: work });
  // The dependencies are the workspace's own.
  symlinkSync(join(SHOWCASE, "node_modules"), join(work, "node_modules"), "junction");
  const run = (args) => execFileSync(process.execPath, args, { cwd: work, encoding: "utf8" });

  assert.match(run(["package/dist/main.js", "--help"]), /^usage: sytui-showcase/u);
  run(["--input-type=module", "-e", showcaseProbe("./package/dist/index.js")]);
});
