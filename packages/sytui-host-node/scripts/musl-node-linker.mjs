#!/usr/bin/env node

import { spawnSync } from "node:child_process";

const TARGETS = Object.freeze({
  "aarch64-unknown-linux-musl": Object.freeze({
    linker: "/usr/bin/aarch64-linux-musl-gcc",
    unwind: "/usr/lib/aarch64-linux-gnu/libgcc_s.so.1",
  }),
  "x86_64-unknown-linux-musl": Object.freeze({
    linker: "/usr/bin/x86_64-linux-musl-gcc",
    unwind: "/usr/lib/x86_64-linux-gnu/libgcc_s.so.1",
  }),
});

function count(linkerArguments, value) {
  return linkerArguments.filter((argument) => argument === value).length;
}

export function rewriteMuslNodeLinkerArguments(linkerArguments, target) {
  const configuration = TARGETS[target];
  if (configuration === undefined) throw new Error("unsupported musl link target");
  for (const required of ["-shared", "-nodefaultlibs", "-lgcc_s", "-lc"]) {
    if (count(linkerArguments, required) !== 1) {
      throw new Error(`expected exactly one ${required} argument`);
    }
  }
  for (const rejected of ["-static", "-static-pie", "-lgcc_eh", "-lgcc"]) {
    if (linkerArguments.includes(rejected)) throw new Error(`unexpected ${rejected} argument`);
  }
  return linkerArguments.map((argument) =>
    argument === "-lgcc_s" ? configuration.unwind : argument,
  );
}

export function runMuslNodeLinker(
  linkerArguments,
  target = process.env.SYTUI_MUSL_LINK_TARGET,
  execute = spawnSync,
) {
  const configuration = target === undefined ? undefined : TARGETS[target];
  if (configuration === undefined) throw new Error("unsupported or missing SYTUI_MUSL_LINK_TARGET");
  const result = execute(
    configuration.linker,
    rewriteMuslNodeLinkerArguments(linkerArguments, target),
    {
      env: process.env,
      stdio: "inherit",
    },
  );
  if (result.error !== undefined) throw result.error;
  return result.status ?? 1;
}

if (process.argv[1] !== undefined && import.meta.filename === process.argv[1]) {
  try {
    process.exitCode = runMuslNodeLinker(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `sytui-musl-linker: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
