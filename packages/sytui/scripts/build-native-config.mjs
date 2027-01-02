import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import provenanceSchema from "../native-provenance-schema.json" with { type: "json" };

export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
export const CONFIG_PATH = join(PACKAGE_ROOT, "native-artifacts.json");
export const CONFIG = readJson(CONFIG_PATH);
export const PROFILE = process.env.SYTUI_NATIVE_PROFILE === "debug" ? "debug" : "release";
export const VERIFY_REPRODUCIBLE =
  process.env.SYTUI_NATIVE_VERIFY_REPRODUCIBLE === "1" ||
  process.argv.includes("--verify-reproducible");
export const DEVELOPMENT = process.env.SYTUI_NATIVE_DEVELOPMENT === "1";
export const LOAD_CHECK = process.env.SYTUI_NATIVE_LOAD_CHECK !== "0";
export const NAPI_REGISTER_SYMBOL = provenanceSchema.nativeSymbol;
export const BUILD_RECORD_PATHS = provenanceSchema.paths.buildRecords;
export const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
export const TARGET_CONFIGURATIONS = provenanceSchema.build.cargo.targetConfigurations;
export const GNU_TARGET_CONFIGURATIONS = provenanceSchema.build.cargo.gnuTargetConfigurations;
export const WINDOWS_MSVC_CONFIGURATION = provenanceSchema.build.windowsMsvc;

export const cells = Object.freeze(
  CONFIG.cells.map((cell) =>
    Object.freeze({
      ...cell,
      absoluteArtifact: join(PACKAGE_ROOT, cell.artifact),
    }),
  ),
);
export const cellsById = new Map(cells.map((cell) => [cell.id, cell]));
const cellsByTarget = new Map(cells.map((cell) => [cell.target, cell]));

function readJson(path) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`SYTUI_NATIVE_CONFIG_INVALID: unable to read ${path}`, { cause: error });
  }
  if (!isRecord(value)) throw new Error(`SYTUI_NATIVE_CONFIG_INVALID: ${path} is not an object`);
  return value;
}

export function isRecord(value) {
  return value !== null && typeof value === "object";
}

/** @returns {never} */
export function fail(code, message) {
  throw new Error(`${code}: ${message}`);
}

export function packagePath(path) {
  return path.split("\\").join("/");
}

export function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function compareOrdinal(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function fileRecord(path) {
  return Object.freeze({
    path: packagePath(relative(REPOSITORY_ROOT, path)),
    sha256: sha256(path),
    bytes: statSync(path).size,
  });
}

export function packageFileRecord(path) {
  return Object.freeze({
    path: packagePath(relative(PACKAGE_ROOT, path)),
    sha256: sha256(path),
    bytes: statSync(path).size,
  });
}

export function logicalFileRecord(path, logicalPath) {
  const bytes = readFileSync(path);
  return Object.freeze({
    path: packagePath(logicalPath),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
  });
}

function currentLinuxLibc() {
  const requested = process.env.SYTUI_NATIVE_LIBC;
  if (requested === "gnu" || requested === "glibc" || requested === "musl") {
    return requested === "glibc" ? "gnu" : requested;
  }
  if (requested !== undefined && requested !== "") {
    fail("SYTUI_NATIVE_PLATFORM_UNSUPPORTED", `unknown Linux libc ${JSON.stringify(requested)}`);
  }

  const report = process.report?.getReport?.();
  const glibcVersion = report?.header?.glibcVersionRuntime;
  if (typeof glibcVersion === "string" && glibcVersion.length > 0) return "gnu";
  if (report !== undefined) return "musl";
  return fail(
    "SYTUI_NATIVE_PLATFORM_UNSUPPORTED",
    "cannot identify the Linux libc; set SYTUI_NATIVE_LIBC to glibc, gnu, or musl",
  );
}

export function hostCellId() {
  const platform = process.env.SYTUI_NATIVE_PLATFORM ?? process.platform;
  const arch = process.env.SYTUI_NATIVE_ARCH ?? process.arch;
  if (platform !== "darwin" && platform !== "linux" && platform !== "win32") {
    fail("SYTUI_NATIVE_PLATFORM_UNSUPPORTED", `no artifact cells for ${platform}/${arch}`);
  }
  if (arch !== "arm64" && arch !== "x64") {
    fail("SYTUI_NATIVE_PLATFORM_UNSUPPORTED", `no artifact cells for ${platform}/${arch}`);
  }
  if (platform === "linux") return `linux-${arch}-${currentLinuxLibc()}`;
  if (platform === "win32") return `win32-${arch}`;
  return `darwin-${arch}`;
}

export function resolveCell() {
  const requestedId = process.env.SYTUI_NATIVE_CELL?.trim();
  const requestedTarget = process.env.CARGO_BUILD_TARGET?.trim();
  const cell =
    requestedId === undefined || requestedId === ""
      ? requestedTarget === undefined || requestedTarget === ""
        ? cellsById.get(hostCellId())
        : cellsByTarget.get(requestedTarget)
      : cellsById.get(requestedId);
  if (cell === undefined) {
    const requested = requestedId ?? requestedTarget ?? hostCellId();
    fail(
      "SYTUI_NATIVE_CELL_UNSUPPORTED",
      `no declared artifact cell for ${requested}; supported cells: ${cells
        .map(({ id }) => id)
        .join(", ")}`,
    );
  }
  if (
    requestedId !== undefined &&
    requestedId !== "" &&
    requestedTarget !== undefined &&
    requestedTarget !== ""
  ) {
    if (cell.target !== requestedTarget) {
      fail(
        "SYTUI_NATIVE_CELL_INVALID",
        `${requestedId} maps to ${cell.target}, not CARGO_BUILD_TARGET=${requestedTarget}`,
      );
    }
  }
  return cell;
}

export function cargoTargetRoot(temporaryRoot) {
  if (temporaryRoot !== undefined) return resolve(temporaryRoot);
  const configured = process.env.CARGO_TARGET_DIR;
  return configured === undefined || configured === ""
    ? join(REPOSITORY_ROOT, "target")
    : resolve(REPOSITORY_ROOT, configured);
}

export function deterministicLinkerFlags(cell) {
  const targetConfiguration = TARGET_CONFIGURATIONS[cell.target];
  if (targetConfiguration !== undefined) {
    return targetConfiguration.rustflags.join(" ");
  }
  if (GNU_TARGET_CONFIGURATIONS[cell.target] !== undefined) return "";
  if (cell.os === "darwin") {
    return "-C link-arg=-Wl,-install_name,/sytui/libsytui_napi.dylib -C link-arg=-Wl,-S -C link-arg=-Wl,-x";
  }
  if (
    cell.os === "win32" &&
    cell.platformAbi === "msvc" &&
    typeof cell.target === "string" &&
    cell.target.endsWith("-pc-windows-msvc")
  ) {
    return "-C link-arg=/Brepro";
  }
  return "";
}

export function cargoTargetLinkerEnvironment(
  cell,
  muslClosure,
  windowsProducer,
  gnuProducer,
  darwinProducer,
) {
  const name = `CARGO_TARGET_${cell.target.replaceAll("-", "_").toUpperCase()}_LINKER`;
  if (WINDOWS_MSVC_CONFIGURATION.targets[cell.target] !== undefined) {
    if (windowsProducer === null || windowsProducer === undefined) {
      fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `Windows producer is missing for ${cell.target}`);
    }
    return { [name]: windowsProducer.linker };
  }
  const gnuConfiguration = GNU_TARGET_CONFIGURATIONS[cell.target];
  if (gnuConfiguration !== undefined) {
    if (gnuProducer === null || gnuProducer === undefined) {
      fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `GNU producer is missing for ${cell.target}`);
    }
    return { [name]: join(REPOSITORY_ROOT, gnuConfiguration.producer.linkerWrapper) };
  }
  if (cell.os === "darwin") {
    if (darwinProducer === null || darwinProducer === undefined) {
      fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `Apple producer is missing for ${cell.target}`);
    }
    return { [name]: darwinProducer.clang };
  }
  const targetConfiguration = TARGET_CONFIGURATIONS[cell.target];
  if (targetConfiguration === undefined) return {};
  if (muslClosure === null || muslClosure === undefined) {
    fail("SYTUI_NATIVE_LINKER_UNTRUSTED", `musl linker closure is missing for ${cell.target}`);
  }
  return { [name]: join(muslClosure.root, targetConfiguration.producer.driver) };
}

export function buildPathAliases(path) {
  const resolved = resolve(path);
  let ancestor = resolved;
  const suffix = [];
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor);
    if (parent === ancestor) break;
    suffix.unshift(basename(ancestor));
    ancestor = parent;
  }
  const canonical = join(realpathSync(ancestor), ...suffix);
  return canonical === resolved ? [resolved] : [canonical, resolved];
}

export function deterministicLinkerArguments(cell) {
  const targetConfiguration = TARGET_CONFIGURATIONS[cell.target];
  if (targetConfiguration !== undefined) return targetConfiguration.rustflags;
  return deterministicLinkerFlags(cell).split(" ").filter(Boolean);
}

export function encodeRustFlags(flags) {
  if (flags.some((flag) => /\p{Cc}/u.test(flag))) {
    fail(
      "SYTUI_NATIVE_BUILD_INPUT_INVALID",
      "native producer Rust flags must not contain control characters",
    );
  }
  return flags.join("\u001f");
}

export function homeDirectory(environment) {
  const home = [environment.HOME, environment.USERPROFILE].find(
    (value) => typeof value === "string" && value.trim() !== "",
  );
  if (home !== undefined) return resolve(home);
  if (
    typeof environment.HOMEDRIVE === "string" &&
    typeof environment.HOMEPATH === "string" &&
    environment.HOMEDRIVE.length > 0 &&
    environment.HOMEPATH.length > 0
  ) {
    return resolve(`${environment.HOMEDRIVE}${environment.HOMEPATH}`);
  }
  return null;
}

export function cargoHomeDirectory(environment) {
  const configured = environment.CARGO_HOME;
  if (typeof configured === "string" && configured.trim() !== "") return resolve(configured);
  const home = homeDirectory(environment);
  return home === null ? null : join(home, ".cargo");
}
