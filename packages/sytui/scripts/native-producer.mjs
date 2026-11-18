import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };

const MUSL_TARGETS = provenanceSchema.build.cargo.targetConfigurations;
const GNU_TARGETS = provenanceSchema.build.cargo.gnuTargetConfigurations;
const DARWIN_CONFIGURATION = provenanceSchema.build.darwinApple;
const DARWIN_TARGETS = Object.freeze(new Set(["aarch64-apple-darwin", "x86_64-apple-darwin"]));
const DARWIN_COMMANDS = Object.freeze({
  codesign: "/usr/bin/codesign",
  xcodeSelect: "/usr/bin/xcode-select",
  xcodebuild: "/usr/bin/xcodebuild",
  xcrun: "/usr/bin/xcrun",
});
const DARWIN_VERSION_PATTERN = /^\d+(?:\.\d+){1,3}$/u;
const DARWIN_BUILD_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

function fail(code, message) {
  throw new Error(`${code}: ${message}`);
}

export function parseCargoJobs(arguments_) {
  let cargoJobs = null;
  for (let index = 0; index < arguments_.length; index += 1) {
    if (arguments_[index] === "--verify-reproducible") continue;
    if (arguments_[index] !== "--cargo-jobs" || cargoJobs !== null) {
      fail("SYTUI_NATIVE_BUILD_INPUT_INVALID", "unknown or duplicate native producer arguments");
    }
    const value = arguments_[index + 1];
    const policy = provenanceSchema.build.cargoJobs;
    const parsed = typeof value === "string" && /^[1-9][0-9]*$/u.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed < policy.minimum || parsed > policy.maximum) {
      fail(
        "SYTUI_NATIVE_BUILD_INPUT_INVALID",
        `--cargo-jobs must be an integer from ${policy.minimum} through ${policy.maximum}`,
      );
    }
    cargoJobs = parsed;
    index += 1;
  }
  return cargoJobs;
}

export function nativeCargoBuildArguments(target, cargoJobs) {
  const args = [...provenanceSchema.build.cargoArgs, target];
  if (cargoJobs !== null) args.push("--jobs", String(cargoJobs));
  return args;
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

function darwinCommand(command, args, environment, run, label) {
  const result = run(command, args, {
    encoding: "utf8",
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (typeof result === "string") return result.trim();
  if (result.error !== undefined || result.status !== 0) {
    fail(
      "SYTUI_NATIVE_LINKER_UNTRUSTED",
      `${label} failed${result.stderr ? `: ${String(result.stderr).trim()}` : ""}`,
    );
  }
  return `${result.stdout ?? ""}`.trim();
}

function darwinRegularFile(path, label) {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    throw new Error(`SYTUI_NATIVE_LINKER_UNTRUSTED: cannot inspect ${label}`, { cause: error });
  }
  if (metadata.isSymbolicLink()) {
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `${label} must not be a symbolic link`);
  }
  if (!metadata.isFile()) fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `${label} is not a file`);
  return path;
}

function darwinCanonicalPath(path, label) {
  if (!isAbsolute(path)) fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `${label} is not absolute`);
  let canonical;
  try {
    canonical = realpathSync(resolve(path));
  } catch (error) {
    throw new Error(`SYTUI_NATIVE_LINKER_UNTRUSTED: cannot resolve ${label}`, { cause: error });
  }
  return canonical;
}

function darwinTrustedPath(path, developerDir, label) {
  const canonical = darwinCanonicalPath(path, label);
  const trustedRoots = [developerDir, "/usr/bin", "/usr/sbin", "/usr/lib"].map(
    (root) => `${resolve(root).replace(/\/$/u, "")}/`,
  );
  if (!trustedRoots.some((root) => canonical.startsWith(root))) {
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `${label} is outside Apple toolchain roots`);
  }
  return darwinRegularFile(canonical, label);
}

function darwinDigest(path, logicalPath) {
  darwinRegularFile(path, logicalPath);
  const bytes = readFileSync(path);
  return Object.freeze({
    path: logicalPath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
  });
}

function darwinProducerDigest(files) {
  const hash = createHash("sha256");
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\0${String(file.bytes)}\0`);
  return hash.digest("hex");
}

function darwinSignature(path, logicalPath, commands, environment, run) {
  const options = { encoding: "utf8", env: environment, stdio: ["ignore", "pipe", "pipe"] };
  const verification = run(commands.codesign, ["--verify", "--strict", path], options);
  const details = run(commands.codesign, ["-dv", "--verbose=4", path], options);
  if (
    verification.error !== undefined ||
    verification.status !== 0 ||
    details.error !== undefined ||
    details.status !== 0
  )
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `Apple code signature is invalid: ${logicalPath}`);
  const output = `${details.stdout ?? ""}\n${details.stderr ?? ""}`;
  const field = (name) => new RegExp(`^${name}=([^\\r\\n]+)$`, "mu").exec(output)?.[1];
  const identifier = field("Identifier");
  const teamIdentifier = field("TeamIdentifier") ?? "not set";
  const cdhash = field("CDHash");
  const authority = /^Authority=([^\r\n]+)$/mu.exec(output)?.[1];
  if (
    typeof identifier !== "string" ||
    identifier.length === 0 ||
    typeof cdhash !== "string" ||
    !/^[a-f0-9]+$/u.test(cdhash) ||
    typeof authority !== "string" ||
    !/(?:Apple|Software Signing)/iu.test(authority)
  )
    fail(
      "SYTUI_NATIVE_LINKER_UNTRUSTED",
      `Apple code signature identity is invalid: ${logicalPath}`,
    );
  return Object.freeze({
    path: logicalPath,
    identifier,
    teamIdentifier,
    cdhash: cdhash.toLowerCase(),
    authority,
  });
}

function darwinXcodeIdentity(output, developerDir) {
  const version = /^Xcode\s+(\d+(?:\.\d+){1,3})$/mu.exec(output)?.[1];
  const build = /^Build version\s+([A-Za-z0-9][A-Za-z0-9._-]*)$/mu.exec(output)?.[1];
  if (
    version === undefined ||
    !DARWIN_VERSION_PATTERN.test(version) ||
    build === undefined ||
    !DARWIN_BUILD_PATTERN.test(build)
  ) {
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `Xcode identity is invalid for ${developerDir}`);
  }
  return Object.freeze({
    kind: basename(developerDir) === "CommandLineTools" ? "command-line-tools" : "xcode",
    version,
    build,
  });
}

function darwinCommandLineToolsIdentity(output, developerDir) {
  const version = /Apple clang version\s+(\d+(?:\.\d+){1,3})/u.exec(output)?.[1];
  const build = /\((clang-[A-Za-z0-9._-]+)\)/u.exec(output)?.[1] ?? version;
  if (version === undefined || !DARWIN_VERSION_PATTERN.test(version)) {
    fail(
      "SYTUI_NATIVE_LINKER_UNTRUSTED",
      `Command Line Tools identity is invalid for ${developerDir}`,
    );
  }
  if (build === undefined || !DARWIN_BUILD_PATTERN.test(build)) {
    fail(
      "SYTUI_NATIVE_LINKER_UNTRUSTED",
      `Command Line Tools build is invalid for ${developerDir}`,
    );
  }
  return Object.freeze({ kind: "command-line-tools", version, build });
}

function darwinSdkIdentity(path, sdkName, reportedBuild) {
  let value;
  try {
    value = JSON.parse(readFileSync(join(path, "SDKSettings.json"), "utf8"));
  } catch (error) {
    throw new Error(`SYTUI_NATIVE_LINKER_UNTRUSTED: cannot read ${sdkName} SDK settings`, {
      cause: error,
    });
  }
  const version = value?.Version;
  const build = value?.ProductBuildVersion ?? value?.BuildMachineOSBuild ?? reportedBuild;
  if (
    typeof version !== "string" ||
    !DARWIN_VERSION_PATTERN.test(version) ||
    typeof build !== "string" ||
    !DARWIN_BUILD_PATTERN.test(build)
  ) {
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `${sdkName} SDK identity is invalid`);
  }
  return Object.freeze({ name: sdkName, version, build });
}

function darwinProducerIdentity(producer, commands, environment, run) {
  const entries = [
    [producer.clang, "bin/clang"],
    [producer.linker, "bin/ld"],
    [producer.nm, "bin/nm"],
    [producer.xcrun, "bin/xcrun"],
    [producer.xcodeSelect, "bin/xcode-select"],
    [join(producer.sdkRoot, "SDKSettings.json"), "sdk/SDKSettings.json"],
  ];
  const files = entries.map(([path, logicalPath]) => darwinDigest(path, logicalPath));
  const signatures = entries
    .slice(0, -1)
    .map(([path, logicalPath]) => darwinSignature(path, logicalPath, commands, environment, run));
  return Object.freeze({
    kind: "apple-clang",
    targetArch: producer.targetArch,
    xcode: producer.xcode,
    sdk: producer.sdk,
    signatures: Object.freeze(signatures),
    files: Object.freeze(files),
    sha256: darwinProducerDigest(files),
  });
}

export function authenticateDarwinProducer(
  cell,
  environment = process.env,
  {
    platform = process.platform,
    commands = DARWIN_COMMANDS,
    run = spawnSync,
    developerRoots = ["/Applications/", "/Library/Developer/", "/Developer"],
  } = {},
) {
  if (!DARWIN_TARGETS.has(cell?.target)) {
    if (
      typeof environment.SYTUI_DARWIN_TOOLCHAIN_ROOT === "string" &&
      environment.SYTUI_DARWIN_TOOLCHAIN_ROOT.trim() !== ""
    ) {
      fail(
        "SYTUI_NATIVE_BUILD_INPUT_INVALID",
        "SYTUI_DARWIN_TOOLCHAIN_ROOT must be unset for non-Darwin builds",
      );
    }
    return null;
  }
  if (platform !== "darwin") {
    fail("SYTUI_NATIVE_PLATFORM_UNSUPPORTED", `Apple target ${cell.target} requires a macOS host`);
  }
  const expectedArch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x64" : null;
  if (expectedArch === null || cell.arch !== expectedArch) {
    fail(
      "SYTUI_NATIVE_PLATFORM_UNSUPPORTED",
      `Apple target ${cell.target} requires a matching macOS host`,
    );
  }
  if (typeof environment.DEVELOPER_DIR === "string" && environment.DEVELOPER_DIR.trim() !== "") {
    fail(
      "SYTUI_NATIVE_BUILD_INPUT_INVALID",
      "DEVELOPER_DIR must be unset for a reproducible native build",
    );
  }
  const selected = darwinCommand(commands.xcodeSelect, ["-p"], environment, run, "xcode-select");
  const developerDir = darwinCanonicalPath(selected, "Apple developer directory");
  if (!developerRoots.some((root) => developerDir === root || developerDir.startsWith(root))) {
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", "Apple developer directory is outside trusted roots");
  }
  const commandEnvironment = { ...environment, DEVELOPER_DIR: developerDir };
  const commandLineTools = basename(developerDir) === "CommandLineTools";
  const sdkName = DARWIN_CONFIGURATION.sdk;
  const sdkPath = darwinCanonicalPath(
    darwinCommand(
      commands.xcrun,
      ["--sdk", sdkName, "--show-sdk-path"],
      commandEnvironment,
      run,
      "xcrun SDK lookup",
    ),
    "Apple SDK path",
  );
  if (!sdkPath.startsWith(`${developerDir}/`)) {
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", "Apple SDK is outside the selected developer directory");
  }
  const sdkSettingsPath = join(sdkPath, "SDKSettings.json");
  darwinRegularFile(sdkSettingsPath, "Apple SDK settings");
  const sdk = darwinSdkIdentity(
    sdkPath,
    sdkName,
    darwinCommand(
      commands.xcrun,
      ["--sdk", sdkName, "--show-sdk-build-version"],
      commandEnvironment,
      run,
      "xcrun SDK build lookup",
    ),
  );
  const find = (name) =>
    darwinTrustedPath(
      darwinCommand(
        commands.xcrun,
        ["--sdk", sdkName, "--find", name],
        commandEnvironment,
        run,
        `xcrun ${name} lookup`,
      ),
      developerDir,
      `Apple ${name}`,
    );
  const producer = {
    developerDir,
    sdkRoot: sdkPath,
    targetArch: cell.arch,
    sdk,
    clang: find("clang"),
    linker: find("ld"),
    nm: find("nm"),
    xcrun: darwinTrustedPath(commands.xcrun, developerDir, "xcrun"),
    xcodeSelect: darwinTrustedPath(commands.xcodeSelect, developerDir, "xcode-select"),
  };
  producer.xcode = commandLineTools
    ? darwinCommandLineToolsIdentity(
        darwinCommand(producer.clang, ["--version"], commandEnvironment, run, "clang"),
        developerDir,
      )
    : darwinXcodeIdentity(
        darwinCommand(commands.xcodebuild, ["-version"], commandEnvironment, run, "xcodebuild"),
        developerDir,
      );
  const identity = darwinProducerIdentity(producer, commands, commandEnvironment, run);
  const assertUnchanged = () => {
    const current = darwinProducerIdentity(producer, commands, commandEnvironment, run);
    if (JSON.stringify(current) !== JSON.stringify(identity)) {
      fail("SYTUI_NATIVE_LINKER_UNTRUSTED", "Apple producer inputs changed after authentication");
    }
  };
  return Object.freeze({
    ...producer,
    assertUnchanged,
    cleanup() {},
    identity,
  });
}

function symbolToolArguments(tool, cell, artifactPath) {
  if (tool === "dumpbin") return ["/exports", artifactPath];
  if (basename(tool) === "readelf") return ["--dyn-syms", "--wide", artifactPath];
  if (cell.os === "darwin") return ["-gU", artifactPath];
  return ["--defined-only", artifactPath];
}

function producerSymbolCheck(
  artifactPath,
  cell,
  windowsProducer,
  gnuProducer,
  darwinProducer,
  nativeSymbol,
  crate,
) {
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
    return fail("SYTUI_NATIVE_SYMBOL_MISSING", `${crate} does not export ${nativeSymbol}`);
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
    return fail(
      "SYTUI_NATIVE_SYMBOL_MISSING",
      `${crate} does not export ${nativeSymbol} for ${cell.id}`,
    );
  }
  if (darwinProducer !== null && darwinProducer !== undefined) {
    const result = spawnSync(
      darwinProducer.nm,
      symbolToolArguments(darwinProducer.nm, cell, artifactPath),
      {
        encoding: "utf8",
        env: { PATH: dirname(darwinProducer.nm) },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    darwinProducer.assertUnchanged();
    if (
      result.error === undefined &&
      result.status === 0 &&
      `${result.stdout ?? ""}\n${result.stderr ?? ""}`.includes(nativeSymbol)
    ) {
      return Object.freeze({ tool: "nm", symbol: nativeSymbol });
    }
    return fail(
      "SYTUI_NATIVE_SYMBOL_MISSING",
      `${crate} does not export ${nativeSymbol} for ${cell.id}`,
    );
  }
  return undefined;
}

function symbolCheck(
  artifactPath,
  cell,
  windowsProducer,
  gnuProducer,
  darwinProducer,
  nativeSymbol,
  crate,
) {
  const produced = producerSymbolCheck(
    artifactPath,
    cell,
    windowsProducer,
    gnuProducer,
    darwinProducer,
    nativeSymbol,
    crate,
  );
  if (produced !== undefined) return produced;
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
  return fail(
    "SYTUI_NATIVE_SYMBOL_MISSING",
    `${crate} does not export ${nativeSymbol} for ${cell.id}`,
  );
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

export function assertNativeArtifactHasNoProducerPaths(artifactPath, pathRemaps) {
  const artifact = readFileSync(artifactPath);
  for (const { path, logical } of pathRemaps) {
    for (const spelling of new Set([path, path.replaceAll("\\", "/")])) {
      if (spelling === logical) continue;
      if (
        artifact.includes(Buffer.from(spelling)) ||
        artifact.includes(Buffer.from(spelling, "utf16le"))
      ) {
        fail(
          "SYTUI_NATIVE_PATH_LEAK",
          `native artifact contains producer path mapped to ${logical}`,
        );
      }
    }
  }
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
  darwinProducer,
  nativeSymbol,
  crate,
}) {
  const symbol = symbolCheck(
    artifactPath,
    cell,
    windowsProducer,
    gnuProducer,
    darwinProducer,
    nativeSymbol,
    crate,
  );
  dynamicDependencyCheck(artifactPath, cell, gnuProducer);
  return Object.freeze({ symbol, glibc: glibcRequirementCheck(artifactPath, cell, gnuProducer) });
}
