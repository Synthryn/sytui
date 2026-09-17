#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const result = spawnSync(
  process.platform === "win32" ? "cargo.exe" : "cargo",
  [
    "test",
    "-p",
    "sytui-engine",
    "--test",
    "frame_path_benchmark",
    "--locked",
    "--",
    "--exact",
    "frame_path_fixtures_are_bounded_and_deterministic",
    "--nocapture",
  ],
  {
    cwd: root,
    env: { ...process.env, SYTUI_FRAME_PATH_BENCHMARK: "1" },
    encoding: "utf8",
    shell: false,
  },
);

if (result.error !== undefined) throw result.error;

const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
const records = output
  .split(/\r?\n/)
  .filter((line) => line.startsWith('{"format":"sytui.frame-path-benchmark"'));

if (result.status !== 0) {
  process.stderr.write(output);
  process.exit(result.status ?? 1);
}
if (records.length === 0) {
  process.stderr.write("frame benchmark produced no NDJSON records\n");
  process.exit(1);
}

process.stdout.write(`${records.join("\n")}\n`);
