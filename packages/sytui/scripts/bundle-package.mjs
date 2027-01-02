#!/usr/bin/env node
// Bundles the package's tsc output into `dist/<name>.bundle.js` entries and flat `dist/chunk-*.js`
// files. Bare imports stay external so each package keeps one runtime identity, and the bundles sit
// at the same depth as the tsc modules so `new URL("../", import.meta.url)` still finds the package
// root. The per-module tsc output is published too: bundlers take it (the `module` export condition),
// because they can drop unused modules of it and cannot drop parts of a merged chunk. Those modules
// lose most of their comments, a megabyte in all: editors show the ones in the `.d.ts` files.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const COMPILE_CACHE_PACKAGE = "@synthryn/sytui";
const ENTRY_PATTERN = /^\.\/dist\/(?<name>[^/]+)\.bundle\.js$/u;
const GENERATED_PATTERN = /^(?:chunk-.+|.+\.bundle|.+\.body)\.js$/u;

/** Entry names (`index`, `ui`, ...) published as `dist/<name>.bundle.js` by `exports` and `bin`. */
export function bundleEntries(manifest) {
  const names = new Set();
  const visit = (value) => {
    if (typeof value === "string") {
      const name = ENTRY_PATTERN.exec(value)?.groups?.name;
      if (name !== undefined) names.add(name);
    } else if (value !== null && typeof value === "object") {
      for (const child of Object.values(value)) visit(child);
    }
  };
  visit(manifest.exports);
  visit(manifest.bin);
  return [...names].toSorted((left, right) => left.localeCompare(right));
}

export async function bundlePackage(packageDirectory) {
  const manifest = JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8"));
  const names = bundleEntries(manifest);
  if (names.length === 0) throw new Error(`${manifest.name} declares no bundle entries`);
  const outdir = join(packageDirectory, "dist");
  for (const file of readdirSync(outdir)) {
    if (GENERATED_PATTERN.test(file)) rmSync(join(outdir, file));
  }
  const bootstrapped = manifest.name === COMPILE_CACHE_PACKAGE;
  // The CLI keeps its own self-invocation check, so it is never wrapped.
  const binNames = new Set(
    Object.values(manifest.bin ?? {}).map((path) => ENTRY_PATTERN.exec(path)?.groups?.name),
  );
  const wrapped = bootstrapped ? names.filter((name) => !binNames.has(name)) : [];
  const result = await build({
    absWorkingDir: packageDirectory,
    entryPoints: names.map((name) => ({
      in: `dist/${name}.js`,
      out: wrapped.includes(name) ? `${name}.body` : `${name}.bundle`,
    })),
    outdir,
    chunkNames: "chunk-[hash]",
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "node",
    target: "node22",
    packages: "external",
    // Workspace `paths` aliases point at sources; bare imports must stay package specifiers.
    tsconfigRaw: {},
    legalComments: "none",
    // One non-ASCII character makes V8 hold a whole file as a two-byte string, which is slower to
    // decode and hash at every load; escaped, the bundles stay one-byte.
    charset: "ascii",
    metafile: true,
    plugins: [selfJsxRuntime(packageDirectory, manifest.name)],
    logLevel: "warning",
  });
  for (const name of wrapped) {
    const exported = result.metafile.outputs[`dist/${name}.body.js`]?.exports;
    if (exported === undefined) throw new Error(`bundle of ${name} has no export metadata`);
    const body = readFileSync(join(outdir, `${name}.body.js`), "utf8");
    const starred = [...body.matchAll(/^export \* from ("[^"\n]+");$/gmu)].flatMap((match) =>
      externalExportNames(packageDirectory, match[1]),
    );
    writeFileSync(
      join(outdir, `${name}.bundle.js`),
      bootstrap(name, [...new Set([...exported, ...starred])]),
    );
  }
  await dropComments(packageDirectory);
  return result.metafile;
}

/**
 * Rewrites the tsc modules in place without the comments between statements. Names, licence comments
 * and the notes bundlers read stay, and the source maps are carried over to the new lines.
 */
async function dropComments(packageDirectory) {
  const modules = readdirSync(join(packageDirectory, "dist"), { recursive: true })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".js") && !GENERATED_PATTERN.test(file));
  await build({
    absWorkingDir: packageDirectory,
    entryPoints: modules.map((file) => `dist/${file}`),
    outdir: "dist",
    outbase: "dist",
    allowOverwrite: true,
    format: "esm",
    target: "esnext",
    tsconfigRaw: {},
    legalComments: "inline",
    charset: "utf8",
    sourcemap: true,
    sourcesContent: false,
    logLevel: "warning",
  });
}

/**
 * Compiled `.tsx` modules import the package's own JSX runtime by name. Resolve that import to the
 * sibling tsc output so the shipped bundle never self-references the package and shares one runtime chunk.
 */
function selfJsxRuntime(packageDirectory, packageName) {
  const filter = new RegExp(`^${packageName}/(jsx-(?:dev-)?runtime)$`);
  return {
    name: "self-jsx-runtime",
    setup(builder) {
      builder.onResolve({ filter }, (args) => ({
        path: join(packageDirectory, "dist", `${filter.exec(args.path)?.[1]}.js`),
      }));
    },
  };
}

/** `export *` of an external package cannot be wrapped blind: name its exports (built earlier). */
function externalExportNames(packageDirectory, specifier) {
  const script = `console.log(JSON.stringify(Object.keys(await import(${specifier}))))`;
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: packageDirectory,
    encoding: "utf8",
  });
  return JSON.parse(output).filter((symbol) => symbol !== "default");
}

function bootstrap(name, exported) {
  const lines = exported
    .filter((symbol) => symbol !== "default")
    .map((symbol) => `export const ${symbol} = body.${symbol};`);
  if (exported.includes("default")) lines.push("export default body.default;");
  return [
    "// Generated: enables the V8 compile cache before the bundle body is loaded.",
    // A namespace import: a runtime without `enableCompileCache` (Deno) still links.
    'import * as nodeModule from "node:module";',
    "nodeModule.enableCompileCache?.();",
    `const body = await import("./${name}.body.js");`,
    ...lines,
    "",
  ].join("\n");
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    await bundlePackage(resolve(process.argv[2] ?? process.cwd()));
  } catch (error) {
    process.stderr.write(
      `sytui-bundle: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
