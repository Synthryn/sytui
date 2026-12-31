#!/usr/bin/env node
// Turns the built workspace into publishable npm tarballs. Source manifests stay private and carry
// no platform `optionalDependencies`; both are applied here, to a throwaway copy.
//
//   npm-stage.mjs natives --out=DIR [--source=SHA]   pack the built native/<cell> packages
//   npm-stage.mjs main --out=DIR [--require-all]     pack @synthryn/sytui over the natives in DIR
//   npm-stage.mjs showcase --out=DIR                 build and pack @synthryn/sytui-showcase
//   npm-stage.mjs verify --out=DIR                   install into a clean consumer, draw a frame
//                                                    and the showcase's pages
//   npm-stage.mjs publish --out=DIR --tag=TAG [--registry=URL] [--dry-run] [--provenance]
//
// `natives`, `main` and `showcase` accept `--registry=URL` to pin `publishConfig` to a private registry.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { basename, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveNpmInvocation } from "./packaged-closure.mjs";
import { syncPackageNotices } from "../build/native-packages.mjs";
import { withNativeOptionalDependencies } from "../../packages/sytui/scripts/native-optional-dependencies.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const HOST = join(ROOT, "packages/sytui");
const SHOWCASE = join(ROOT, "showcase");
const MAIN_NAME = "@synthryn/sytui";
const SHOWCASE_NAME = "@synthryn/sytui-showcase";
export const PUBLISHED_CELLS = Object.freeze([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64-gnu",
  "linux-arm64-gnu",
  "linux-x64-musl",
  "win32-x64",
]);
const PROBE_TEXT = "consumer frame ok";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const nativeName = (cell) => `${MAIN_NAME}-${cell}`;
const tarballName = (name, version) => `${name.slice(1).replace("/", "-")}-${version}.tgz`;

function hostCell() {
  if (process.platform !== "linux") return `${process.platform}-${process.arch}`;
  const libc = process.report.getReport().header.glibcVersionRuntime ? "gnu" : "musl";
  return `linux-${process.arch}-${libc}`;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: "pipe", ...options });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    // Inherited output is on the terminal already, and null here.
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    throw new Error(`${command} ${args.join(" ")} failed:\n${output}`);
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

function stagedManifest(manifest, { registry, source, natives = [] }) {
  const staged = {
    ...manifest,
    publishConfig: registry === undefined ? { access: "public" } : { registry },
    // Lets the nightly job tell whether anything changed since the last publication.
    ...(source === undefined ? {} : { sytuiSource: source }),
  };
  delete staged.private;
  delete staged.scripts;
  delete staged.devDependencies;
  // A package manager skips an optional dependency whose `engines` refuse the running Node, and
  // pnpm keeps it skipped after Node changes. The main package states the range, and loading
  // names it, so the platform packages must always install.
  if (PUBLISHED_CELLS.some((cell) => manifest.name === nativeName(cell))) delete staged.engines;
  return withNativeOptionalDependencies(staged, natives, manifest.version);
}

/**
 * Copies the files git tracks under the directories `names` of `root` to the same paths in
 * `destination`: a working tree also holds build caches, secrets and unfinished files.
 */
export function copyTracked(root, names, destination) {
  const listed = run("git", ["-C", root, "ls-files", "-z", "--", ...names]);
  for (const file of listed.split("\0").filter(Boolean)) {
    cpSync(join(root, file), join(destination, file));
  }
}

/**
 * Calls `consume` with a throwaway copy of the package at `directory`. `extras` are repository directories
 * whose tracked files go into it under the same name, `generate` writes further files, and
 * `manifest` rewrites its package.json. The package's `files` names what is packed of them.
 */
export function withPackageCopy(directory, { exclude, extras = [], generate, manifest }, consume) {
  const work = mkdtempSync(join(tmpdir(), "sytui-npm-stage-"));
  try {
    cpSync(directory, work, {
      recursive: true,
      filter: (path) => !path.endsWith(`${sep}node_modules`) && path !== exclude,
    });
    if (extras.length > 0) copyTracked(ROOT, extras, work);
    generate?.(work);
    // Left untouched otherwise: a bundle's manifest must be the checkout's, byte for byte.
    if (manifest !== undefined) {
      const manifestPath = join(work, "package.json");
      writeFileSync(manifestPath, `${JSON.stringify(manifest(readJson(manifestPath)), null, 2)}\n`);
    }
    return consume(work);
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
}

function pack(directory, out, options, content = {}) {
  const manifest = (authored) => stagedManifest(authored, options);
  withPackageCopy(directory, { ...content, manifest }, (work) => {
    // npm 10 reports an array, npm 12 an object keyed by package name.
    const [{ filename }] = Object.values(
      JSON.parse(
        npm(["pack", "--ignore-scripts", "--json", "--pack-destination", out], { cwd: work }),
      ),
    );
    console.log(`packed ${filename}`);
  });
}

/**
 * What the main package ships besides its own directory: the agent skill, the examples that
 * `sytui starter --template` copies, and the documentation both name.
 */
export async function mainPackageContent() {
  // Loaded here: the documentation build needs esbuild, which staging the natives does not.
  const { stageSite, writeAgentFiles } = await import("../docs/build.mjs");
  const { pages, sections } = await stageSite();
  return {
    extras: ["skills", "examples"],
    generate: (work) => writeAgentFiles(work, sections, pages, "docs/"),
  };
}

function refuseDevelopment(text, label) {
  if (JSON.parse(text).development !== undefined) {
    throw new Error(
      `${label} is from a development build (development: true); it is never staged or published`,
    );
  }
}

// A module without its own matching attestation could be a development build that failed midway.
function assertReleaseModules(packageDirectory) {
  const nativeDirectory = join(packageDirectory, "dist/native");
  const files = readdirSync(nativeDirectory);
  for (const file of files.filter((name) => name.endsWith(".json"))) {
    const path = join(nativeDirectory, file);
    refuseDevelopment(readFileSync(path, "utf8"), path);
  }
  const { cells } = readJson(join(packageDirectory, "native-artifacts.json"));
  const cell = cells.find(({ id }) => id === basename(packageDirectory));
  for (const file of files.filter((name) => name.endsWith(".node"))) {
    const path = join(nativeDirectory, file);
    const attestation = join(packageDirectory, cell.attestation);
    const digest = createHash("sha256").update(readFileSync(path)).digest("hex");
    if (!existsSync(attestation) || readJson(attestation).sha256 !== digest) {
      throw new Error(`${path} has no matching attestation; rebuild it before staging`);
    }
  }
}

export function stageNatives(out, options, root = ROOT) {
  const cells = PUBLISHED_CELLS.filter((cell) =>
    existsSync(join(root, "native", cell, "dist/native")),
  );
  if (cells.length === 0) throw new Error("no native package is built; run `pnpm run build` first");
  for (const cell of cells) assertReleaseModules(join(root, "native", cell));
  for (const cell of cells) pack(join(root, "native", cell), out, options);
}

async function stageMain(out, { requireAll, ...options }) {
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
    { ...(await mainPackageContent()), exclude: join(HOST, "dist/native") },
  );
}

/** Packs the showcase as it is built; the licence is the repository's. */
export function packShowcase(out, options = {}) {
  pack(SHOWCASE, out, options, {
    generate: (work) => cpSync(join(ROOT, "LICENSE"), join(work, "LICENSE")),
  });
}

// Built here: `build:typescript` covers the packages only, and empties the showcase's output.
function stageShowcase(out, options) {
  npm(["run", "build"], { cwd: SHOWCASE });
  packShowcase(out, options);
}

/** Draws every application page of the showcase imported from `specifier`: they read their source. */
export const showcaseProbe = (specifier) => `
const { createElement } = await import("react");
const { componentThemeCss } = await import("${MAIN_NAME}");
const { render } = await import("${MAIN_NAME}/testing");
const { APP_PAGES, Showcase } = await import(${JSON.stringify(specifier)});
for (const page of APP_PAGES) {
  const view = await render(createElement(Showcase, { initialSlug: page.slug }), {
    columns: 100,
    rows: 32,
    tailwind: { theme: componentThemeCss() },
  });
  if (view.queryByRole("document", { name: page.name }) === null) {
    throw new Error(\`the showcase did not draw its \${page.name} page\`);
  }
  await view.unmount();
}`;

function verify(out) {
  const { version, devDependencies } = readJson(join(HOST, "package.json"));
  const file = (name) => `file:${resolve(out, tarballName(name, version))}`;
  if (!existsSync(join(out, tarballName(SHOWCASE_NAME, version)))) {
    throw new Error(`the ${SHOWCASE_NAME}@${version} tarball is missing in ${out}`);
  }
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
        dependencies: {
          [MAIN_NAME]: file(MAIN_NAME),
          [SHOWCASE_NAME]: file(SHOWCASE_NAME),
          react: devDependencies.react,
        },
        // The showcase's own pin of the main package resolves to the tarball as well.
        overrides: { ...overrides, [MAIN_NAME]: `$${MAIN_NAME}` },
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
    run(process.execPath, ["--input-type=module", "-e", showcaseProbe(SHOWCASE_NAME)], {
      cwd: consumer,
    });
    const help = npm(["exec", "--offline", "--", "sytui-showcase", "--help"], { cwd: consumer });
    if (!help.startsWith("usage: sytui-showcase")) {
      throw new Error(`the sytui-showcase command did not print its usage:\n${help}`);
    }
    console.log(`verified ${SHOWCASE_NAME}@${version}`);
  } finally {
    rmSync(consumer, { force: true, recursive: true });
  }
}

const isNative = (file) => PUBLISHED_CELLS.some((cell) => file.includes(`sytui-${cell}-`));
const isShowcase = (file) => file.startsWith("synthryn-sytui-showcase-");

/** 0 for a platform package, 1 for the main package, 2 for the showcase. */
const publishRank = (file) => (isNative(file) ? 0 : isShowcase(file) ? 2 : 1);

/**
 * Platform packages, then the main package, then the showcase: a package must never point at a
 * version that is not there.
 */
function publishOrder(files) {
  return files.toSorted((left, right) => publishRank(left) - publishRank(right));
}

function assertReleaseTarball(path) {
  const records = run("tar", ["-tzf", path])
    .split("\n")
    .filter((entry) => /^package\/dist\/native\/.+\.json$/u.test(entry));
  for (const entry of records) {
    refuseDevelopment(run("tar", ["-xOzf", path, entry]), `${path} ${entry}`);
  }
}

export function publish(out, { tag, registry, dryRun, provenance }) {
  if (tag === undefined) throw new Error("publish needs --tag");
  const target = registry === undefined ? [] : ["--registry", registry];
  const files = publishOrder(readdirSync(out).filter((name) => name.endsWith(".tgz")));
  for (const file of files) assertReleaseTarball(join(out, file));
  for (const file of files) {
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
    // npm lists a tarball's files on stderr: the publication's log keeps them.
    npm(
      [
        "publish",
        resolve(out, file),
        "--access",
        "public",
        "--tag",
        tag,
        ...target,
        ...(provenance ? ["--provenance"] : []),
        ...(dryRun ? ["--dry-run"] : []),
      ],
      { stdio: "inherit" },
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
    else if (command === "main")
      await stageMain(out, { ...manifest, requireAll: flag("require-all") });
    else if (command === "showcase") stageShowcase(out, manifest);
    else if (command === "verify") verify(out);
    else if (command === "publish") {
      publish(out, {
        tag: option("tag"),
        registry: option("registry"),
        dryRun: flag("dry-run"),
        provenance: flag("provenance"),
      });
    } else throw new Error("usage: npm-stage.mjs natives|main|showcase|verify|publish --out=DIR");
  } catch (error) {
    console.error(`npm-stage: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
