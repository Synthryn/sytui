// Packed-consumer smoke for the native wake path: installs the packed `@synthryn/sytui` tarball and drives
// the bundled `@synthryn/sytui/testing` entry through a commit that only a native-session wake can deliver.
// The scheduler and raw-session wake semantics are covered in-repo by `native-slice-smoke.mjs`; the
// packed archive publishes no host entry, so this consumer proves the same path through public API.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  packagedClosureArchives,
  resolveNpmInvocation,
  sourceRevision,
} from "../../../../scripts/release/packaged-closure.mjs";
import { packExternalDependencies } from "../../../../scripts/release/offline-consumer-packages.mjs";

const execFileAsync = promisify(execFile);
const npmInvocation = resolveNpmInvocation({
  execPath:
    process.platform === "win32" && typeof process.versions.bun === "string"
      ? process.env.npm_node_execpath
      : process.execPath,
});

const PROBE_SOURCE = String.raw`
import assert from "node:assert/strict";
import { createElement, useEffect, useState } from "react";
import { Text } from "@synthryn/sytui";
import { render } from "@synthryn/sytui/testing";

const ticked = Promise.withResolvers();

function Ticker() {
  const [ticks, setTicks] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTicks((value) => value + 1), 10);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (ticks >= 3) ticked.resolve();
  }, [ticks]);
  return createElement(Text, null, "native wake tick " + (ticks >= 3 ? "settled" : "pending"));
}

const result = await render(createElement(Ticker));
assert.match(result.frame(), /native wake tick/u);
// findByText is bounded by event-loop turns, so first wait for the timer-driven ticks themselves.
await ticked.promise;
await result.findByText("native wake tick settled");
await result.unmount();
process.exit(0);
`;

function runtimeCommand() {
  const requested = process.argv[2] ?? "node";
  if (requested === "node") return process.execPath;
  if (requested === "bun")
    return typeof process.versions.bun === "string" ? process.execPath : "bun";
  throw new Error(`unsupported packed runtime: ${requested}`);
}

function packedArchive() {
  // CI may point at a downloaded closure; a tier run uses the one its package-closure step wrote.
  const root = join(import.meta.dirname, "../../../..");
  const closureDirectory =
    process.env.SYTUI_TEST_PACKAGED_CLOSURE_DIR ?? join(root, "dist/packaged-closure");
  const archive = packagedClosureArchives(closureDirectory, ["@synthryn/sytui"], {
    expectedSourceRevision: process.env.SYTUI_SOURCE_REVISION ?? sourceRevision(root),
  }).get("@synthryn/sytui");
  if (archive === undefined) throw new Error("missing packed archive for sytui");
  return archive;
}

async function run() {
  const archive = packedArchive();
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "sytui-packed-native-slice-"));
  try {
    await writeFile(
      join(temporaryDirectory, "package.json"),
      `${JSON.stringify(
        {
          name: "sytui-packed-native-slice",
          private: true,
          type: "module",
          dependencies: {
            "@synthryn/sytui": `file:${archive}`,
            ...packExternalDependencies(["@synthryn/sytui"], join(temporaryDirectory, "externals")),
          },
        },
        null,
        2,
      )}\n`,
    );
    await execFileAsync(
      npmInvocation.command,
      [
        ...npmInvocation.args,
        "install",
        "--ignore-scripts",
        "--offline",
        "--no-audit",
        "--no-fund",
        "--no-package-lock",
        "--loglevel=error",
      ],
      {
        cwd: temporaryDirectory,
        env: { ...process.env, COREPACK_ENABLE_STRICT: "0", npm_config_loglevel: "error" },
        maxBuffer: 1_000_000,
      },
    );
    const probePath = join(temporaryDirectory, "probe.mjs");
    await writeFile(probePath, PROBE_SOURCE);
    await execFileAsync(runtimeCommand(), [probePath], {
      cwd: temporaryDirectory,
      env: process.env,
      maxBuffer: 1_000_000,
    });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
  process.stdout.write(
    `sytui: packed native slice consumer passed (${process.argv[2] ?? "node"})\n`,
  );
}

await run();
