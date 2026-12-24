import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));

// The file name differs per platform; the build manifest names the one built here.
function builtArtifact() {
  const manifest = JSON.parse(
    readFileSync(path("../../packages/sytui/dist/native/manifest.json"), "utf8"),
  );
  return path(`../../packages/sytui/${manifest.built.artifact.path}`);
}

// Runs the campaign against the built module, so a protocol change the script does not follow fails.
void test("the completion campaign commits against the built native module", () => {
  const report = JSON.parse(
    execFileSync(
      process.execPath,
      [
        path("completion.mjs"),
        "--artifact",
        builtArtifact(),
        "--repeats",
        "1",
        "--samples",
        "2",
        "--sizes",
        "100",
      ],
      { encoding: "utf8" },
    ),
  );
  assert.ok(report.sizes[100].pooled.armed.rust.totalMicrosP50 >= 0);
});
