import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import {
  packagedClosureArchives,
  resolveNpmInvocation,
} from "../../../../scripts/release/packaged-closure.mjs";

const execFileAsync = promisify(execFile);
const npmInvocation = resolveNpmInvocation({
  execPath:
    process.platform === "win32" && typeof process.versions.bun === "string"
      ? process.env.npm_node_execpath
      : process.execPath,
});
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageNames = ["@sytui/spec", "@sytui/core", "@sytui/jsx", "@sytui/host-node"];

function runtimeCommand() {
  const requested = process.argv[2] ?? "node";
  if (requested === "node") return process.execPath;
  if (requested === "bun")
    return typeof process.versions.bun === "string" ? process.execPath : "bun";
  throw new Error(`unsupported packed runtime: ${requested}`);
}

async function run() {
  const closureDirectory = process.env.SYTUI_PACKAGED_CLOSURE_DIR;
  if (closureDirectory === undefined) {
    throw new Error("SYTUI_PACKAGED_CLOSURE_DIR is required for packed native slice smoke");
  }
  const archives = packagedClosureArchives(closureDirectory, packageNames);
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "sytui-packed-native-slice-"));
  try {
    const dependencies = Object.fromEntries(
      packageNames.map((name) => {
        const archive = archives.get(name);
        if (archive === undefined) throw new Error(`missing packed archive for ${name}`);
        return [name, `file:${archive}`];
      }),
    );
    await writeFile(
      join(temporaryDirectory, "package.json"),
      `${JSON.stringify({ name: "sytui-packed-native-slice", private: true, type: "module", dependencies }, null, 2)}\n`,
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
        "--package-lock=false",
      ],
      {
        cwd: temporaryDirectory,
        env: {
          ...process.env,
          npm_config_cache: join(temporaryDirectory, "npm-cache"),
          npm_config_loglevel: "error",
        },
        maxBuffer: 1_000_000,
      },
    );
    const source = await readFile(join(packageRoot, "test/native-slice-smoke.mjs"), "utf8");
    const rewritten = source.replace(
      'import * as host from "../dist/index.js";',
      'const host = await import("../../src/host/index.ts");',
    );
    if (rewritten === source)
      throw new Error("packed native slice smoke import boundary was not rewritten");
    const probePath = join(temporaryDirectory, "probe.mjs");
    await writeFile(probePath, rewritten);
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
