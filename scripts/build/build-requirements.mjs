import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { resolveCell } from "../../packages/sytui/scripts/build-native-config.mjs";
import provenanceSchema from "../../packages/sytui/native-provenance-schema.json" with { type: "json" };

function onPath(name, env) {
  return (env.PATH ?? "").split(delimiter).some((directory) => {
    if (directory === "") return false;
    const path = join(directory, name);
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
}

function pinnedRustInstalled(root, env) {
  const channel = /^channel\s*=\s*"([^"]+)"/mu.exec(
    readFileSync(join(root, "rust-toolchain.toml"), "utf8"),
  )?.[1];
  const home = env.RUSTUP_HOME || (env.HOME ? join(env.HOME, ".rustup") : undefined);
  const toolchains = home === undefined ? undefined : join(home, "toolchains");
  const installed =
    toolchains !== undefined &&
    existsSync(toolchains) &&
    readdirSync(toolchains).some(
      (name) =>
        name.startsWith(`${channel}-`) && existsSync(join(toolchains, name, "bin", "rustc")),
    );
  return { channel, installed };
}

/**
 * Everything the native build needs from the machine and cannot find, so one run reports all of it.
 * Presence only: the native producer still authenticates what it uses.
 */
export function missingBuildRequirements({
  root,
  env = process.env,
  platform = process.platform,
  target = resolveCell().target,
  run = spawnSync,
}) {
  if (env.SYTUI_NATIVE_PREBUILT === "1" || platform === "win32") return [];
  const missing = [];
  const rust = pinnedRustInstalled(root, env);
  if (!rust.installed) {
    missing.push(
      `Rust ${rust.channel}: rustup toolchain install ${rust.channel} --profile minimal --component clippy,rustfmt`,
    );
  }
  if (platform === "darwin") {
    if (run("/usr/bin/xcode-select", ["-p"], { stdio: "ignore" }).status !== 0) {
      missing.push("C compiler: Xcode or the Command Line Tools (xcode-select --install)");
    }
  } else if (!onPath("g++", env)) {
    missing.push("C compiler: g++");
  }
  for (const name of ["python3", "make"]) {
    if (!onPath(name, env)) missing.push(name);
  }
  const gnu = provenanceSchema.build.cargo.gnuTargetConfigurations[target];
  if (gnu !== undefined) {
    const directory = env.SYTUI_GNU_TOOLCHAIN_ROOT?.trim();
    if (!directory || !existsSync(join(directory, gnu.producer.driver))) {
      missing.push(
        `GNU toolchain: fetch it with \`pnpm run toolchain:gnu <directory>\` (or extract ${gnu.producer.image}) and set SYTUI_GNU_TOOLCHAIN_ROOT to that directory`,
      );
    }
    if (!env.SYTUI_GNU_MACHINE?.trim()) {
      missing.push(`SYTUI_GNU_MACHINE=${gnu.producer.machine}`);
    }
  } else if (target.endsWith("-musl") && !env.SYTUI_MUSL_TOOLCHAIN_ROOT?.trim()) {
    missing.push("musl toolchain: set SYTUI_MUSL_TOOLCHAIN_ROOT");
  }
  return missing;
}

export function assertBuildRequirements(options) {
  const missing = missingBuildRequirements(options);
  if (missing.length === 0) return;
  throw new Error(
    `the native build is missing:\n${missing.map((item) => `  - ${item}`).join("\n")}\nSee CONTRIBUTING.md.`,
  );
}
