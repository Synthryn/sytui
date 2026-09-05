import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };

const MUSL_TARGETS = provenanceSchema.build.cargo.targetConfigurations;
const GNU_TARGETS = provenanceSchema.build.cargo.gnuTargetConfigurations;

function fail(code, message) {
  throw new Error(`${code}: ${message}`);
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function sha256Tree(root) {
  const hash = createHash("sha256");
  function visit(path, logicalPath) {
    const metadata = lstatSync(path);
    if (metadata.isDirectory()) {
      hash.update(`directory\0${logicalPath}\0`);
      for (const name of readdirSync(path).toSorted())
        visit(join(path, name), join(logicalPath, name));
      return;
    }
    if (metadata.isFile()) {
      hash.update(`file\0${logicalPath}\0${sha256(path)}\0`);
      return;
    }
    if (metadata.isSymbolicLink()) {
      hash.update(`symlink\0${logicalPath}\0${readlinkSync(path)}\0`);
      return;
    }
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `unsupported linker closure entry ${path}`);
  }
  visit(root, ".");
  return hash.digest("hex");
}

function closureMetadata(path, label) {
  try {
    return lstatSync(path);
  } catch (error) {
    throw new Error(`SYTUI_NATIVE_LINKER_UNTRUSTED: cannot inspect ${label}`, { cause: error });
  }
}

function authenticateClosure(root, configuration, target, label) {
  const rootMetadata = closureMetadata(root, `${label} closure root`);
  if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) {
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `${label} closure root is not a directory`);
  }
  for (const requiredPath of configuration.producer.requiredPaths) {
    const segments = requiredPath.split("/");
    if (
      isAbsolute(requiredPath) ||
      requiredPath.includes("\\") ||
      segments.some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `${label} closure path is invalid`);
    }
    const metadata = closureMetadata(join(root, requiredPath), requiredPath);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `${label} input is invalid: ${requiredPath}`);
    }
  }
  let closureSha256;
  try {
    closureSha256 = sha256Tree(root);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("SYTUI_NATIVE_LINKER_UNTRUSTED:")) {
      throw error;
    }
    throw new Error(`SYTUI_NATIVE_LINKER_UNTRUSTED: cannot hash ${label} closure`, {
      cause: error,
    });
  }
  if (closureSha256 !== configuration.producer.closureSha256) {
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `${label} closure is stale for ${target}`);
  }
  return closureSha256;
}

export function authenticateMuslLinkerClosure(cell, environment = process.env) {
  const configuration = MUSL_TARGETS[cell.target];
  const configuredRoot = environment.SYTUI_MUSL_TOOLCHAIN_ROOT?.trim();
  if (configuration === undefined) {
    if (configuredRoot !== undefined && configuredRoot !== "") {
      fail(
        "SYTUI_NATIVE_BUILD_INPUT_INVALID",
        "SYTUI_MUSL_TOOLCHAIN_ROOT must be unset for non-musl builds",
      );
    }
    return null;
  }
  if (configuredRoot === undefined || configuredRoot === "" || !isAbsolute(configuredRoot)) {
    fail(
      "SYTUI_NATIVE_LINKER_UNTRUSTED",
      `SYTUI_MUSL_TOOLCHAIN_ROOT must name the extracted ${configuration.producer.image} closure`,
    );
  }
  const root = resolve(configuredRoot);
  const closureSha256 = authenticateClosure(root, configuration, cell.target, "musl linker");
  return Object.freeze({ root, closureSha256 });
}

export function authenticateGnuProducerClosure(cell, environment = process.env) {
  const configuration = GNU_TARGETS[cell.target];
  const configuredRoot = environment.SYTUI_GNU_TOOLCHAIN_ROOT?.trim();
  if (configuration === undefined) {
    if (configuredRoot !== undefined && configuredRoot !== "") {
      fail(
        "SYTUI_NATIVE_BUILD_INPUT_INVALID",
        "SYTUI_GNU_TOOLCHAIN_ROOT must be unset for non-GNU builds",
      );
    }
    return null;
  }
  if (configuredRoot === undefined || configuredRoot === "" || !isAbsolute(configuredRoot)) {
    fail(
      "SYTUI_NATIVE_LINKER_UNTRUSTED",
      `SYTUI_GNU_TOOLCHAIN_ROOT must name the extracted ${configuration.producer.image} closure`,
    );
  }
  const root = resolve(configuredRoot);
  const closureSha256 = authenticateClosure(root, configuration, cell.target, "GNU producer");
  return Object.freeze({
    root,
    closureSha256,
    configuration,
    linker: join(root, configuration.producer.driver),
    readelf: join(root, configuration.producer.readelf),
  });
}

export function gnuProducerToolEnvironment(gnuProducer) {
  return {
    PATH: dirname(gnuProducer.linker),
  };
}

function symbolToolArguments(tool, cell, artifactPath) {
  if (tool === "dumpbin") return ["/exports", artifactPath];
  if (basename(tool) === "readelf") return ["--dyn-syms", "--wide", artifactPath];
  if (cell.os === "darwin") return ["-gU", artifactPath];
  return ["--defined-only", artifactPath];
}

function symbolCheck(artifactPath, cell, windowsProducer, gnuProducer, nativeSymbol, crate) {
  if (windowsProducer !== null && windowsProducer !== undefined) {
    const result = spawnSync(
      windowsProducer.dumpbin,
      symbolToolArguments("dumpbin", cell, artifactPath),
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    windowsProducer.assertUnchanged();
    if (
      result.error === undefined &&
      result.status === 0 &&
      `${result.stdout ?? ""}\n${result.stderr ?? ""}`.includes(nativeSymbol)
    ) {
      return Object.freeze({ tool: "dumpbin", symbol: nativeSymbol });
    }
    fail("SYTUI_NATIVE_SYMBOL_MISSING", `${crate} does not export ${nativeSymbol}`);
  }
  if (gnuProducer !== null && gnuProducer !== undefined) {
    const result = spawnSync(
      gnuProducer.readelf,
      symbolToolArguments(gnuProducer.readelf, cell, artifactPath),
      {
        encoding: "utf8",
        env: gnuProducerToolEnvironment(gnuProducer),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    if (
      result.error === undefined &&
      result.status === 0 &&
      `${result.stdout ?? ""}\n${result.stderr ?? ""}`.includes(nativeSymbol)
    ) {
      return Object.freeze({
        tool: gnuProducer.configuration.producer.readelf,
        symbol: nativeSymbol,
      });
    }
    fail("SYTUI_NATIVE_SYMBOL_MISSING", `${crate} does not export ${nativeSymbol} for ${cell.id}`);
  }
  const tools =
    cell.os === "win32"
      ? ["dumpbin", "llvm-nm", "nm"]
      : cell.os === "darwin"
        ? ["nm", "llvm-nm"]
        : ["readelf", "llvm-nm", "nm"];
  let inspected = false;
  for (const tool of tools) {
    const result = spawnSync(tool, symbolToolArguments(tool, cell, artifactPath), {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    if (result.error !== undefined) continue;
    inspected = true;
    if (
      result.status === 0 &&
      `${result.stdout ?? ""}\n${result.stderr ?? ""}`.includes(nativeSymbol)
    ) {
      return Object.freeze({ tool, symbol: nativeSymbol });
    }
  }
  if (!inspected) {
    fail(
      "SYTUI_NATIVE_SYMBOL_TOOL_MISSING",
      `no symbol inspection tool is available for ${cell.id}; install nm, llvm-nm, readelf, or dumpbin`,
    );
  }
  fail("SYTUI_NATIVE_SYMBOL_MISSING", `${crate} does not export ${nativeSymbol} for ${cell.id}`);
}

function dynamicDependencyCheck(artifactPath, cell, gnuProducer) {
  const configuration = GNU_TARGETS[cell.target] ?? MUSL_TARGETS[cell.target];
  if (configuration === undefined) return;
  const readelf = gnuProducer?.readelf ?? "readelf";
  const result = spawnSync(readelf, ["--dynamic", "--wide", artifactPath], {
    encoding: "utf8",
    ...(gnuProducer === null || gnuProducer === undefined
      ? {}
      : { env: gnuProducerToolEnvironment(gnuProducer) }),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (result.error !== undefined) {
    fail("SYTUI_NATIVE_DEPENDENCY_TOOL_MISSING", `readelf is required for ${cell.id}`);
  }
  if (result.status !== 0) {
    fail("SYTUI_NATIVE_DEPENDENCY_INVALID", `readelf could not inspect ${cell.id}`);
  }
  const libraries = [...result.stdout.matchAll(/\(NEEDED\).*\[([^\]]+)\]/gu)].map(
    (match) => match[1],
  );
  if (JSON.stringify(libraries) !== JSON.stringify(configuration.dynamicDependencies)) {
    fail(
      "SYTUI_NATIVE_DEPENDENCY_INVALID",
      `${cell.id} depends on ${JSON.stringify(libraries)}, expected ${JSON.stringify(configuration.dynamicDependencies)}`,
    );
  }
}

function versionParts(value) {
  const parts = value.split(".").map(Number);
  return parts.length >= 2 && parts.every((part) => Number.isSafeInteger(part) && part >= 0)
    ? parts
    : null;
}

function compareVersions(left, right) {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function maximumRequiredGlibcVersion(output) {
  const requirements = [...output.matchAll(/\bName:\s+(GLIBC_[^\s]+)/gu)].map((match) => match[1]);
  const unsupported = requirements.find(
    (requirement) => !/^GLIBC_\d+(?:\.\d+)+$/u.test(requirement),
  );
  if (unsupported !== undefined) {
    fail("SYTUI_NATIVE_GLIBC_REQUIREMENT_INVALID", `unsupported GLIBC requirement ${unsupported}`);
  }
  const versions = requirements.map((requirement) => requirement.slice("GLIBC_".length));
  return versions
    .toSorted((left, right) => compareVersions(versionParts(left), versionParts(right)))
    .at(-1);
}

function glibcRequirementCheck(artifactPath, cell, gnuProducer) {
  if (gnuProducer === null || gnuProducer === undefined) return null;
  const result = spawnSync(gnuProducer.readelf, ["--version-info", "--wide", artifactPath], {
    encoding: "utf8",
    env: gnuProducerToolEnvironment(gnuProducer),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (result.error !== undefined || result.status !== 0) {
    fail("SYTUI_NATIVE_ABI_INSPECTION_FAILED", `readelf could not inspect ${cell.id}`);
  }
  const maximumRequired = maximumRequiredGlibcVersion(result.stdout);
  const baseline = gnuProducer.configuration.producer.glibcBaseline;
  const requiredParts = maximumRequired === undefined ? null : versionParts(maximumRequired);
  const baselineParts = versionParts(baseline);
  if (
    requiredParts === null ||
    baselineParts === null ||
    compareVersions(requiredParts, baselineParts) > 0
  ) {
    fail(
      "SYTUI_NATIVE_GLIBC_BASELINE_EXCEEDED",
      `${cell.id} requires ${maximumRequired === undefined ? "an unknown GLIBC version" : `GLIBC_${maximumRequired}`}, supported baseline is GLIBC_${baseline}`,
    );
  }
  return Object.freeze({ family: "glibc", baseline, maximumRequired });
}

export function inspectNativeArtifact({
  artifactPath,
  cell,
  windowsProducer,
  gnuProducer,
  nativeSymbol,
  crate,
}) {
  const symbol = symbolCheck(artifactPath, cell, windowsProducer, gnuProducer, nativeSymbol, crate);
  dynamicDependencyCheck(artifactPath, cell, gnuProducer);
  return Object.freeze({ symbol, glibc: glibcRequirementCheck(artifactPath, cell, gnuProducer) });
}
