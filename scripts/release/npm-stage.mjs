#!/usr/bin/env node
// Turns the built workspace into publishable npm tarballs. Source manifests stay private and carry
// no platform `optionalDependencies`; both are applied here, to a throwaway copy.
//
//   npm-stage.mjs natives --out=DIR [--source=SHA]   pack the built native/<cell> packages
//   npm-stage.mjs main --out=DIR [--require-all]     pack @synthryn/sytui over the natives in DIR
//   npm-stage.mjs verify --out=DIR                   install into a clean consumer and draw a frame
//   npm-stage.mjs publish --out=DIR --tag=TAG [--registry=URL] [--dry-run] [--provenance]
//
// `natives` and `main` accept `--registry=URL` to pin `publishConfig` to a private registry.

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveNpmInvocation } from "./packaged-closure.mjs";
import { syncPackageNotices } from "../build/native-packages.mjs";
import { withNativeOptionalDependencies } from "../../packages/sytui/scripts/native-optional-dependencies.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const HOST = join(ROOT, "packages/sytui");
export const MAIN_NAME = "@synthryn/sytui";
export const PUBLISHED_CELLS = Object.freeze([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64-gnu",
  "linux-arm64-gnu",
]);
const PROBE_TEXT = "consumer frame ok";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const nativeName = (cell) => `${MAIN_NAME}-${cell}`;
const tarballName = (name, version) => `${name.slice(1).replace("/", "-")}-${version}.tgz`;

export function hostCell() {
  if (process.platform !== "linux") return `${process.platform}-${process.arch}`;
  const libc = process.report.getReport().header.glibcVersionRuntime ? "gnu" : "musl";
  return `linux-${process.arch}-${libc}`;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: "pipe", ...options });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
  }
  return result.stdout;
}

function npm(args, options) {
  const invocation = resolveNpmInvocation({ execPath: process.execPath });
  return run(invocation.command, [...invocation.args, ...args], {
    ...options,
    env: { ...process.env, COREPACK_ENABLE_STRICT: "0", ...options?.env },
  });
}

export function stagedManifest(manifest, { registry, source, natives = [] }) {
  const staged = {
    ...manifest,
    publishConfig: registry === undefined ? { access: "public" } : { registry },
    // Lets the nightly job tell whether anything changed since the last publication.
    ...(source === undefined ? {} : { sytuiSource: source }),
  };
  delete staged.private;
  delete staged.scripts;
  delete staged.devDependencies;
  return withNativeOptionalDependencies(staged, natives, manifest.version);
}

function pack(directory, out, options, { exclude } = {}) {
  const work = mkdtempSync(join(tmpdir(), "sytui-npm-stage-"));
  try {
    cpSync(directory, work, {
      recursive: true,
      filter: (path) => !path.endsWith(`${sep}node_modules`) && path !== exclude,
    });
    const manifestPath = join(work, "package.json");
    writeFileSync(
      manifestPath,
      `${JSON.stringify(stagedManifest(readJson(manifestPath), options), null, 2)}\n`,
    );
    // npm 10 reports an array, npm 12 an object keyed by package name.
    const [{ filename }] = Object.values(
      JSON.parse(
        npm(["pack", "--ignore-scripts", "--json", "--pack-destination", out], { cwd: work }),
      ),
    );
    console.log(`packed ${filename}`);
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
}

function stageNatives(out, options) {
  const cells = PUBLISHED_CELLS.filter((cell) =>
    existsSync(join(ROOT, "native", cell, "dist/native")),
  );
  if (cells.length === 0) throw new Error("no native package is built; run `pnpm run build` first");
  for (const cell of cells) pack(join(ROOT, "native", cell), out, options);
}

function stageMain(out, { requireAll, ...options }) {
  const { version } = readJson(join(HOST, "package.json"));
  const cells = PUBLISHED_CELLS.filter((cell) =>
    existsSync(join(out, tarballName(nativeName(cell), version))),
  );
  const missing = PUBLISHED_CELLS.filter((cell) => !cells.includes(cell));
  if (cells.length === 0 || (requireAll && missing.length > 0)) {
    throw new Error(`native tarballs missing at ${version} in ${out}: ${missing.join(", ")}`);
  }
  if (!existsSync(join(HOST, "dist/index.bundle.js"))) {
    throw new Error("the TypeScript output is missing; run `pnpm run build:typescript` first");
  }
  syncPackageNotices(ROOT);
  // Binaries ship in the platform packages only.
  pack(
    HOST,
    out,
    { ...options, natives: cells.map(nativeName) },
    {
      exclude: join(HOST, "dist/native"),
    },
  );
}

function verify(out) {
  const { version, devDependencies } = readJson(join(HOST, "package.json"));
  const file = (name) => `file:${resolve(out, tarballName(name, version))}`;
  const consumer = mkdtempSync(join(tmpdir(), "sytui-npm-consumer-"));
  try {
    // The tarballs are on no registry yet, so platform packages resolve to their files.
    const overrides = Object.fromEntries(
      PUBLISHED_CELLS.filter((cell) =>
        existsSync(join(out, tarballName(nativeName(cell), version))),
      ).map((cell) => [nativeName(cell), file(nativeName(cell))]),
    );
    writeFileSync(
      join(consumer, "package.json"),
      JSON.stringify({
        name: "sytui-consumer",
        private: true,
        type: "module",
        dependencies: { [MAIN_NAME]: file(MAIN_NAME), react: devDependencies.react },
        overrides,
      }),
    );
    npm(["install", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock"], {
      cwd: consumer,
    });
    // Importing never opens the addon; drawing a frame does.
    const probe = `
      const { createElement } = await import("react");
      const { render } = await import("${MAIN_NAME}/testing");
      const view = await render(createElement("text", null, "${PROBE_TEXT}"), { columns: 40, rows: 4 });
      const frame = view.frame();
      await view.unmount();
      if (!frame.includes("${PROBE_TEXT}")) process.exit(1);
      console.log(frame.trimEnd());`;
    process.stdout.write(
      run(process.execPath, ["--input-type=module", "-e", probe], { cwd: consumer }),
    );
    console.log(`verified ${MAIN_NAME}@${version} with ${nativeName(hostCell())}`);
  } finally {
    rmSync(consumer, { force: true, recursive: true });
  }
}

const isNative = (file) => PUBLISHED_CELLS.some((cell) => file.includes(`sytui-${cell}-`));

/** Platform packages first: the main package must never point at a version that is not there. */
export function publishOrder(files) {
  return files.toSorted((left, right) => Number(isNative(right)) - Number(isNative(left)));
}

function publish(out, { tag, registry, dryRun, provenance }) {
  if (tag === undefined) throw new Error("publish needs --tag");
  const target = registry === undefined ? [] : ["--registry", registry];
  for (const file of publishOrder(readdirSync(out).filter((name) => name.endsWith(".tgz")))) {
    const { name, version } = JSON.parse(
      run("tar", ["-xOzf", join(out, file), "package/package.json"]),
    );
    // A rerun after a partial publication skips what already landed.
    const view = spawnSync("npm", ["view", `${name}@${version}`, "version", ...target], {
      encoding: "utf8",
    });
    if (!dryRun && view.status === 0 && view.stdout.trim() === version) {
      console.log(`already published ${name}@${version}`);
      continue;
    }
    process.stdout.write(
      npm([
        "publish",
        resolve(out, file),
        "--access",
        "public",
        "--tag",
        tag,
        ...target,
        ...(provenance ? ["--provenance"] : []),
        ...(dryRun ? ["--dry-run"] : []),
      ]),
    );
  }
}

const option = (name) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const flag = (name) => process.argv.includes(`--${name}`);

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const command = process.argv[2];
    const out = resolve(option("out") ?? "dist/npm");
    mkdirSync(out, { recursive: true });
    const manifest = { registry: option("registry"), source: option("source") };
    if (command === "natives") stageNatives(out, manifest);
    else if (command === "main") stageMain(out, { ...manifest, requireAll: flag("require-all") });
    else if (command === "verify") verify(out);
    else if (command === "publish") {
      publish(out, {
        tag: option("tag"),
        registry: option("registry"),
        dryRun: flag("dry-run"),
        provenance: flag("provenance"),
      });
    } else throw new Error("usage: npm-stage.mjs natives|main|verify|publish --out=DIR");
  } catch (error) {
    console.error(`npm-stage: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
