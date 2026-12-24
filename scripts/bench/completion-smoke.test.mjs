import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));

// Runs the campaign against the built module, so a protocol change the script does not follow fails.
void test("the completion campaign commits against the built native module", () => {
  const report = JSON.parse(
    execFileSync(
      process.execPath,
      [
        path("completion.mjs"),
        "--artifact",
        path("../../packages/sytui/dist/native/sytui-napi.node"),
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
