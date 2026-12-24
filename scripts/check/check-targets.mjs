// Type-checks the Rust code for targets no job builds on, so a host-only dependency fails early.
// The targets are not part of the pinned toolchain (release builds refuse extra ones), so outside
// CI a target that is not installed is reported and left out.
import { execFileSync, spawnSync } from "node:child_process";

const PORTABLE_CRATES = ["engine", "engine-markup", "protocol", "frontend", "terminal"];
const CHECKS = [
  ["x86_64-pc-windows-msvc", "--workspace", "--all-targets"],
  ["x86_64-pc-windows-gnu", "-p", "sytui-terminal", "--lib"],
  ["aarch64-apple-darwin", "--workspace"],
  ["x86_64-apple-darwin", "--workspace"],
  ["wasm32-unknown-unknown", ...PORTABLE_CRATES.flatMap((name) => ["-p", `sytui-${name}`])],
];

const installed = process.env.CI
  ? undefined
  : execFileSync("rustup", ["target", "list", "--installed"], { encoding: "utf8" }).split(/\s+/u);

let failed = false;
for (const [target, ...selection] of CHECKS) {
  if (installed && !installed.includes(target)) {
    console.log(`targets: ${target} is not installed; not checked`);
    continue;
  }
  const run = spawnSync("cargo", ["check", "--locked", "--target", target, ...selection], {
    stdio: "inherit",
    // The terminal crate has no adapter for wasm32, which leaves the adapters' shared code unused.
    env: target.startsWith("wasm32")
      ? process.env
      : { ...process.env, RUSTFLAGS: "--deny warnings" },
  });
  if (run.status !== 0) failed = true;
}
process.exitCode = failed ? 1 : 0;
