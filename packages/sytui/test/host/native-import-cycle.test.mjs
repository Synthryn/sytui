import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "oxc-parser";

const sourceRoot = fileURLToPath(new URL("../../src/host/", import.meta.url));
const sourceFiles = new Set();

function collectTypeScriptFiles(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) collectTypeScriptFiles(path);
    else if (entry.isFile() && path.endsWith(".ts")) sourceFiles.add(path);
  }
}

function resolveSourceImport(from, specifier) {
  const path = resolve(dirname(from), specifier);
  const candidates = path.endsWith(".ts")
    ? [path]
    : [path, `${path}.ts`, resolve(path, "index.ts")];
  return candidates.find((candidate) => sourceFiles.has(candidate));
}

function runtimeImports(path) {
  const { errors, program } = parseSync(path, readFileSync(path, "utf8"), {
    sourceType: "module",
  });
  assert.deepEqual(errors, [], `could not parse ${relative(sourceRoot, path)}`);
  const dependencies = [];
  for (const statement of program.body) {
    let specifier;
    let isRuntime = false;
    if (statement.type === "ImportDeclaration") {
      specifier = statement.source.value;
      isRuntime =
        statement.importKind !== "type" &&
        (statement.specifiers.length === 0 ||
          statement.specifiers.some((item) => item.importKind !== "type"));
    } else if (
      statement.type === "ExportNamedDeclaration" ||
      statement.type === "ExportAllDeclaration"
    ) {
      specifier = statement.source?.value;
      isRuntime =
        statement.exportKind !== "type" &&
        (statement.type === "ExportAllDeclaration" ||
          statement.specifiers.length === 0 ||
          statement.specifiers.some((item) => item.exportKind !== "type"));
    }
    if (isRuntime && typeof specifier === "string" && specifier.startsWith(".")) {
      const dependency = resolveSourceImport(path, specifier);
      if (dependency !== undefined) dependencies.push(dependency);
    }
  }
  return dependencies;
}

collectTypeScriptFiles(sourceRoot);

function findRuntimeImportCycle() {
  const visiting = new Set();
  const visited = new Set();
  const stack = [];
  let cycle;
  const visit = (path) => {
    if (cycle !== undefined || visited.has(path)) return;
    if (visiting.has(path)) {
      cycle = [...stack.slice(stack.indexOf(path)), path];
      return;
    }
    visiting.add(path);
    stack.push(path);
    for (const dependency of runtimeImports(path)) visit(dependency);
    stack.pop();
    visiting.delete(path);
    visited.add(path);
  };
  for (const path of sourceFiles) visit(path);
  return cycle;
}

void test("host source has no runtime import cycles", () => {
  const cycle = findRuntimeImportCycle();
  assert.equal(
    cycle,
    undefined,
    `runtime import cycle: ${cycle?.map((path) => relative(sourceRoot, path)).join(" -> ")}`,
  );
});

void test("native facade, loader, and binding import without cycle failures", async () => {
  const [native, loader, binding, runtime, errors] = await Promise.all([
    import("../../dist/host/native.js"),
    import("../../dist/host/native-loader.js"),
    import("../../dist/host/native-binding.js"),
    import("../../dist/host/native-session-runtime-private.js"),
    import("../../dist/host/native-loader-error.js"),
  ]);
  assert.equal(native.loadNativeBinding, loader.loadNativeBinding);
  // The facade no longer re-exports `asNativeBinding` (938af36d); the binding
  // module owns it and the loader consumes it directly.
  assert.equal(typeof binding.asNativeBinding, "function");
  assert.equal(native.nativeSessionHandle, runtime.nativeSessionHandle);
  assert.equal(native.NativeLoaderError, errors.NativeLoaderError);
  assert.equal(
    errors.isOwnedNativeLoaderError(
      new native.NativeLoaderError("SYTUI_NATIVE_ARTIFACT_INVALID", "cycle smoke"),
    ),
    true,
  );
});
