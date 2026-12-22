import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const subreaper = fileURLToPath(new URL("./subreaper.py", import.meta.url));
const run = (script) => spawnSync("python3", [subreaper, "sh", "-c", script], { encoding: "utf8" });

void test("passes the command's exit status through", () => {
  assert.equal(run("exit 3").status, 3);
  assert.equal(run("kill -TERM $$").status, 128 + 15);
});

void test(
  "reaps an orphan that exits after its parent",
  { skip: process.platform !== "linux" },
  () => {
    // The helper's parent shell exits at once, so the reaper adopts it; a zombie child of the
    // reaper after it exited would still hold a process slot.
    const result = run(
      // A process can exit between the glob and the read, so each stat file is read on its own.
      '(sleep 0.1 &); sleep 0.5; for f in /proc/[0-9]*/stat; do cat "$f" 2>/dev/null; done | awk -v p=$PPID \'$3 == "Z" && $4 == p { n += 1 } END { print n + 0 }\'',
    );
    assert.equal(result.stdout.trim(), "0");
  },
);
