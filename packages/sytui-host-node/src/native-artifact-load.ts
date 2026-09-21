import { Buffer } from "node:buffer";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  NATIVE_BUILD_CONFIGURATION,
  verifyArtifactIntegrity,
  type NativeArtifactDescriptor,
  type NativeArtifactErrorCode,
} from "./native-artifact.ts";
import { mapDelete, mapGet, mapKeys, mapSet, mapSize, nativeMap } from "./native-map.ts";
import { NATIVE_PROVENANCE_SCHEMA } from "./native-provenance.ts";

export { nativeBindingCacheKey } from "./native-cache-key.ts";

type NativeArtifactLoadErrorCode = NativeArtifactErrorCode | "SYTUI_NATIVE_ARTIFACT_MISSING";

type NativeArtifactLoadFailure = (
  code: NativeArtifactLoadErrorCode,
  message: string,
  artifactPath?: string,
) => Error;

interface NativeSnapshotOwner {
  readonly device: string;
  readonly inode: string;
  readonly pid: number;
  readonly processStartedAt: string | null;
  readonly schemaVersion: 1 | 2;
  readonly token: string;
}

export class NativeArtifactLoadError extends Error {}

export interface NativeArtifactLoadOptions {
  readonly descriptorPathAvailable?: (path: string) => boolean;
  readonly platform?: NodeJS.Platform;
}

interface NativeArtifactSnapshot {
  readonly directory: string;
  readonly fileDescriptor: number;
  readonly path: string;
  readonly rootDescriptor: number | null;
}

interface WindowsSnapshotRoot {
  readonly descriptor: number;
  readonly device: string;
  readonly directory: string;
  readonly inode: string;
  readonly processStartedAt: string;
}

const loadedNativeArtifacts = nativeMap<string, unknown>();

interface NativeBindingCacheEntry<Value> {
  readonly value: Value;
  readonly fingerprints: ReadonlyMap<string, string>;
}

function isNativeBindingCacheEntry<Value>(value: unknown): value is NativeBindingCacheEntry<Value> {
  return value !== null && typeof value === "object" && "value" in value && "fingerprints" in value;
}

export interface NativeBindingAdmissionSnapshot {
  readonly paths: readonly string[];
  readonly fingerprints: ReadonlyMap<string, string> | null;
  readonly symlinkPath: string | null;
}

export function nativeFileFingerprint(path: string): string | null {
  try {
    const stats = lstatSync(path, { bigint: true });
    if (stats.isSymbolicLink()) return null;
    return [stats.dev, stats.ino, stats.mode, stats.size, stats.mtimeNs, stats.ctimeNs]
      .map(String)
      .join(":");
  } catch {
    return null;
  }
}

function nativeBindingAdmissionFingerprints(paths: readonly string[]): {
  readonly fingerprints: ReadonlyMap<string, string> | null;
  readonly symlinkPath: string | null;
} {
  const fingerprints = nativeMap<string, string>();
  for (const path of paths) {
    try {
      const stats = lstatSync(path, { bigint: true });
      if (stats.isSymbolicLink()) return { fingerprints: null, symlinkPath: path };
      mapSet(
        fingerprints,
        path,
        [stats.dev, stats.ino, stats.mode, stats.size, stats.mtimeNs, stats.ctimeNs]
          .map(String)
          .join(":"),
      );
    } catch {
      return { fingerprints: null, symlinkPath: null };
    }
  }
  return { fingerprints, symlinkPath: null };
}

export function nativeBindingManifestPaths(packageRoot: string): readonly string[] {
  return [
    resolve(packageRoot, "package.json"),
    resolve(packageRoot, "native-artifacts.json"),
    resolve(packageRoot, "dist/native/manifest.json"),
  ];
}

function nativeBindingAdmissionSnapshotForPaths(
  paths: readonly string[],
  failure?: (code: NativeArtifactErrorCode, message: string, path?: string) => Error,
  expected?: ReadonlyMap<string, string> | null,
): NativeBindingAdmissionSnapshot {
  const admission = nativeBindingAdmissionFingerprints(paths);
  if (failure !== undefined && admission.symlinkPath !== null) {
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact trust input must not be a symbolic link",
      admission.symlinkPath,
    );
  }
  if (
    failure !== undefined &&
    expected !== undefined &&
    (expected === null ||
      admission.fingerprints === null ||
      !nativeBindingFingerprintsMatch(expected, admission.fingerprints))
  ) {
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native package manifest inputs changed during admission",
      paths[0],
    );
  }
  return { paths, ...admission };
}

export function nativeBindingManifestAdmissionSnapshot(
  packageRoot: string,
  failure?: (code: NativeArtifactErrorCode, message: string, path?: string) => Error,
  expected?: ReadonlyMap<string, string> | null,
): NativeBindingAdmissionSnapshot {
  return nativeBindingAdmissionSnapshotForPaths(
    nativeBindingManifestPaths(packageRoot),
    failure,
    expected,
  );
}

export function nativeBindingFileFingerprints(
  paths: readonly string[],
): ReadonlyMap<string, string> | null {
  const fingerprints = nativeMap<string, string>();
  for (const path of paths) {
    const fingerprint = nativeFileFingerprint(path);
    if (fingerprint === null) return null;
    mapSet(fingerprints, path, fingerprint);
  }
  return fingerprints;
}

export function nativeBindingFingerprintsMatch(
  expected: ReadonlyMap<string, string>,
  actual: ReadonlyMap<string, string> | null,
): boolean {
  if (actual === null || mapSize(expected) !== mapSize(actual)) return false;
  for (const path of mapKeys(expected)) {
    if (typeof path !== "string") return false;
    if (mapGet(actual, path) !== mapGet(expected, path)) return false;
  }
  return true;
}

/** Reuse a verified binding only while every verified input keeps its filesystem identity. */
export function createNativeBindingCache<Value>(limit: number): {
  readonly get: (key: string | null) => Value | undefined;
  readonly set: (
    key: string | null,
    value: Value,
    fingerprints: ReadonlyMap<string, string>,
  ) => void;
  readonly admit: (
    key: string | null,
    value: Value,
    fingerprints: ReadonlyMap<string, string> | null,
    paths: readonly string[],
  ) => void;
} {
  const entries = nativeMap<string, NativeBindingCacheEntry<Value>>();
  const set = (key: string | null, value: Value, fingerprints: ReadonlyMap<string, string>) => {
    if (key === null) return;
    mapDelete(entries, key);
    const copiedFingerprints = nativeMap<string, string>();
    for (const path of mapKeys(fingerprints)) {
      if (typeof path !== "string") continue;
      const fingerprint = mapGet(fingerprints, path);
      if (typeof fingerprint !== "string") continue;
      mapSet(copiedFingerprints, path, fingerprint);
    }
    mapSet(entries, key, { value, fingerprints: copiedFingerprints });
    while (mapSize(entries) > limit) {
      const oldestKey: unknown = mapKeys(entries).next().value;
      if (typeof oldestKey !== "string") break;
      mapDelete(entries, oldestKey);
    }
  };
  return {
    get(key): Value | undefined {
      if (key === null) return undefined;
      const entry = mapGet(entries, key);
      if (!isNativeBindingCacheEntry<Value>(entry)) return undefined;
      if (
        !nativeBindingFingerprintsMatch(
          entry.fingerprints,
          nativeBindingFileFingerprints(
            [...mapKeys(entry.fingerprints)].filter(
              (path): path is string => typeof path === "string",
            ),
          ),
        )
      ) {
        mapDelete(entries, key);
        return undefined;
      }
      mapDelete(entries, key);
      mapSet(entries, key, entry);
      return entry.value;
    },
    set,
    admit(key, value, fingerprints, paths): void {
      if (
        key === null ||
        fingerprints === null ||
        !nativeBindingFingerprintsMatch(fingerprints, nativeBindingFileFingerprints(paths))
      )
        return;
      set(key, value, fingerprints);
    },
  };
}

export function nativeBindingFingerprintPaths(
  packageRoot: string,
  artifactPath: string,
  descriptor: NativeArtifactDescriptor,
): readonly string[] {
  const attestationPath =
    descriptor.attestation === undefined ? null : resolve(packageRoot, descriptor.attestation);
  const checksumPath = resolve(
    packageRoot,
    `${descriptor.path}${NATIVE_PROVENANCE_SCHEMA.paths.artifactChecksumSuffix}`,
  );
  const compatibilityPath = resolve(
    packageRoot,
    NATIVE_PROVENANCE_SCHEMA.paths.compatibilityAttestation,
  );
  const compatibilityMetadataPath = resolve(
    packageRoot,
    `${NATIVE_BUILD_CONFIGURATION.artifact}.provenance.json`,
  );
  return [
    ...nativeBindingManifestPaths(packageRoot),
    artifactPath,
    checksumPath,
    ...(attestationPath === null ? [] : [attestationPath]),
    compatibilityPath,
    compatibilityMetadataPath,
    ...Object.values(NATIVE_PROVENANCE_SCHEMA.paths.buildRecords).map((path) =>
      resolve(packageRoot, path),
    ),
    ...NATIVE_PROVENANCE_SCHEMA.paths.provenanceNoticeFiles.map((path) =>
      resolve(packageRoot, path),
    ),
    ...NATIVE_PROVENANCE_SCHEMA.paths.attestationNoticeFiles.map((path) =>
      resolve(packageRoot, path),
    ),
  ].filter((path, index, paths) => paths.indexOf(path) === index);
}

export function nativeBindingAdmissionSnapshot(
  packageRoot: string,
  artifactPath: string,
  descriptor: NativeArtifactDescriptor,
  failure?: (code: NativeArtifactErrorCode, message: string, path?: string) => Error,
): NativeBindingAdmissionSnapshot {
  const paths = nativeBindingFingerprintPaths(packageRoot, artifactPath, descriptor);
  return nativeBindingAdmissionSnapshotForPaths(paths, failure);
}

export function nativeBindingRequestPath(
  artifactPath: string | URL | undefined,
  packageRoot: string,
  failure: (code: NativeArtifactErrorCode, message: string, path?: string) => Error,
): string | null {
  if (artifactPath === undefined) return null;
  if (artifactPath instanceof URL) {
    if (artifactPath.protocol !== "file:") {
      throw failure(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "native artifact URL must use the file protocol",
      );
    }
    return fileURLToPath(artifactPath);
  }
  if (typeof artifactPath !== "string")
    throw failure("SYTUI_NATIVE_ARTIFACT_INVALID", "artifactPath must be a string or file URL");
  return isAbsolute(artifactPath) ? artifactPath : resolve(packageRoot, artifactPath);
}
const SNAPSHOT_RECLAIM_LIMIT = 64;
const SNAPSHOT_PROCESS_START_PATTERN = /^[1-9][0-9]{0,19}$/u;
const SNAPSHOT_TOKEN_PATTERN = /^[a-f0-9]{32}$/u;
const SNAPSHOT_SUFFIX_PATTERN = /^[A-Za-z0-9_-]{6}$/u;
const SNAPSHOT_NAME_PATTERN = /^[1-9][0-9]{0,19}-[a-f0-9]{32}-[A-Za-z0-9_-]{6}$/u;
const SNAPSHOT_RECLAIM_NAME_PATTERN = /^\.reclaim-[a-f0-9]{32}$/u;
const WINDOWS_SNAPSHOT_ROOT_SCRIPT = String.raw`
$ErrorActionPreference = "Stop"
$base = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
if ([String]::IsNullOrWhiteSpace($base) -or -not [IO.Path]::IsPathRooted($base)) { exit 8 }
$baseDirectory = [IO.DirectoryInfo]::new($base)
if (
  -not $baseDirectory.Exists -or
  (($baseDirectory.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)
) { exit 9 }
$path = [IO.Path]::Combine($baseDirectory.FullName, "sytui-native-snapshots-v1")
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$inheritance = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
$security = [Security.AccessControl.DirectorySecurity]::new()
$security.SetOwner($sid)
$security.SetAccessRuleProtection($true, $false)
$security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
  $sid,
  [Security.AccessControl.FileSystemRights]::FullControl,
  $inheritance,
  [Security.AccessControl.PropagationFlags]::None,
  [Security.AccessControl.AccessControlType]::Allow
))
if (-not [IO.Directory]::Exists($path)) {
  [void][IO.Directory]::CreateDirectory($path, $security)
}
$directory = [IO.DirectoryInfo]::new($path)
$directory.Refresh()
if (
  -not $directory.Exists -or
  (($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)
) { exit 10 }
$actual = $directory.GetAccessControl(
  [Security.AccessControl.AccessControlSections]::Owner -bor [Security.AccessControl.AccessControlSections]::Access
)
$rules = @($actual.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]))
if (
  -not $actual.AreAccessRulesProtected -or
  -not $actual.GetOwner([Security.Principal.SecurityIdentifier]).Equals($sid) -or
  $rules.Count -ne 1
) { exit 11 }
$rule = $rules[0]
if (
  -not $rule.IdentityReference.Equals($sid) -or
  $rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
  $rule.FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl -or
  $rule.InheritanceFlags -ne $inheritance -or
  $rule.PropagationFlags -ne [Security.AccessControl.PropagationFlags]::None -or
  $rule.IsInherited
) { exit 12 }
$ownerProcess = [Diagnostics.Process]::GetProcessById(__PID__)
$startedAt = $ownerProcess.StartTime.ToUniversalTime().Ticks.ToString([Globalization.CultureInfo]::InvariantCulture)
$value = $directory.FullName + [Char]0 + $startedAt
[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value)))
`;
const WINDOWS_PROCESS_LIFETIME_SCRIPT = String.raw`
$ErrorActionPreference = "Stop"
try {
  $ownerProcess = [Diagnostics.Process]::GetProcessById(__PID__)
} catch [ArgumentException] {
  exit 3
}
try {
  $startedAt = $ownerProcess.StartTime.ToUniversalTime().Ticks.ToString([Globalization.CultureInfo]::InvariantCulture)
} catch {
  exit 4
}
if ($startedAt -eq "__STARTED_AT__") { exit 0 }
exit 3
`;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorCode(cause: unknown): unknown {
  return cause !== null && typeof cause === "object" ? Reflect.get(cause, "code") : undefined;
}

function removeSnapshot(directory: string): boolean {
  try {
    rmSync(directory, { force: true, recursive: true });
    return true;
  } catch {
    return false;
  }
}

function windowsPowerShell(): string {
  return join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
}

function runWindowsPowerShell(script: string): SpawnSyncReturns<string> {
  const encodedScript = Buffer.from(script, "utf16le").toString("base64");
  return spawnSync(
    windowsPowerShell(),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodedScript],
    { encoding: "utf8", timeout: 10_000, windowsHide: true },
  );
}

function openWindowsSnapshotRoot(): WindowsSnapshotRoot {
  const result = runWindowsPowerShell(
    WINDOWS_SNAPSHOT_ROOT_SCRIPT.replace("__PID__", String(process.pid)),
  );
  if (result.error !== undefined || result.status !== 0) {
    throw new NativeArtifactLoadError("native snapshot root trust could not be established");
  }
  const encoded = result.stdout.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)) {
    throw new NativeArtifactLoadError("native snapshot root identity is invalid");
  }
  const [directory, processStartedAt, extra] = Buffer.from(encoded, "base64")
    .toString("utf8")
    .split("\0");
  if (
    directory === undefined ||
    processStartedAt === undefined ||
    extra !== undefined ||
    !isAbsolute(directory) ||
    !SNAPSHOT_PROCESS_START_PATTERN.test(processStartedAt)
  ) {
    throw new NativeArtifactLoadError("native snapshot root identity is invalid");
  }
  const pathIdentity = lstatSync(directory, { bigint: true });
  if (!pathIdentity.isDirectory() || pathIdentity.isSymbolicLink()) {
    throw new NativeArtifactLoadError("native snapshot root identity is invalid");
  }
  const descriptor = openSync(directory, constants.O_RDONLY);
  const root: WindowsSnapshotRoot = {
    descriptor,
    device: pathIdentity.dev.toString(),
    directory,
    inode: pathIdentity.ino.toString(),
    processStartedAt,
  };
  try {
    requireWindowsSnapshotRoot(root);
    return root;
  } catch (cause: unknown) {
    closeSync(descriptor);
    throw cause;
  }
}

function requireWindowsSnapshotRoot(root: WindowsSnapshotRoot): void {
  const held = fstatSync(root.descriptor, { bigint: true });
  const current = lstatSync(root.directory, { bigint: true });
  if (
    !held.isDirectory() ||
    !current.isDirectory() ||
    current.isSymbolicLink() ||
    held.dev.toString() !== root.device ||
    held.ino.toString() !== root.inode ||
    current.dev.toString() !== root.device ||
    current.ino.toString() !== root.inode
  ) {
    throw new NativeArtifactLoadError("native snapshot root identity changed");
  }
}

function readWindowsSnapshotRoot(root: WindowsSnapshotRoot): string[] {
  requireWindowsSnapshotRoot(root);
  const names = readdirSync(root.directory);
  requireWindowsSnapshotRoot(root);
  return names;
}

function snapshotOwner(path: string): NativeSnapshotOwner | null {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(path, "owner.json"), "utf8")) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const schemaVersion = value.schemaVersion;
  const processStartedAt = value.processStartedAt;
  if (
    (schemaVersion !== 1 && schemaVersion !== 2) ||
    Object.keys(value).length !== (schemaVersion === 1 ? 5 : 6) ||
    typeof value.device !== "string" ||
    typeof value.inode !== "string" ||
    typeof value.pid !== "number" ||
    !Number.isSafeInteger(value.pid) ||
    value.pid < 1 ||
    typeof value.token !== "string" ||
    !SNAPSHOT_TOKEN_PATTERN.test(value.token)
  ) {
    return null;
  }
  let normalizedProcessStartedAt: string | null = null;
  if (schemaVersion === 2) {
    if (
      typeof processStartedAt !== "string" ||
      !SNAPSHOT_PROCESS_START_PATTERN.test(processStartedAt)
    ) {
      return null;
    }
    normalizedProcessStartedAt = processStartedAt;
  }
  return {
    device: value.device,
    inode: value.inode,
    pid: value.pid,
    processStartedAt: normalizedProcessStartedAt,
    schemaVersion,
    token: value.token,
  };
}

function snapshotDirectory(path: string): NonNullable<ReturnType<typeof lstatSync>> | null {
  let identity: NonNullable<ReturnType<typeof lstatSync>>;
  try {
    identity = lstatSync(path, { bigint: true });
  } catch {
    return null;
  }
  return identity.isDirectory() && !identity.isSymbolicLink() ? identity : null;
}

function authenticatedSnapshotOwner(path: string): NativeSnapshotOwner | null {
  const owner = snapshotOwner(path);
  if (owner === null) return null;
  const identity = snapshotDirectory(path);
  return identity !== null &&
    identity.dev.toString() === owner.device &&
    identity.ino.toString() === owner.inode
    ? owner
    : null;
}

function ownedSnapshot(path: string, name: string): NativeSnapshotOwner | null {
  const owner = authenticatedSnapshotOwner(path);
  if (owner === null) return null;
  const suffix = name.slice(`${owner.pid}-${owner.token}-`.length);
  return name.startsWith(`${owner.pid}-${owner.token}-`) &&
    SNAPSHOT_SUFFIX_PATTERN.test(suffix) &&
    SNAPSHOT_NAME_PATTERN.test(name)
    ? owner
    : null;
}

function sameSnapshotOwner(left: NativeSnapshotOwner, right: NativeSnapshotOwner): boolean {
  return (
    left.device === right.device &&
    left.inode === right.inode &&
    left.pid === right.pid &&
    left.processStartedAt === right.processStartedAt &&
    left.schemaVersion === right.schemaVersion &&
    left.token === right.token
  );
}

function quarantineSnapshot(root: WindowsSnapshotRoot, path: string): string | null {
  if (snapshotDirectory(path) === null) return null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const quarantine = join(root.directory, `.reclaim-${randomBytes(16).toString("hex")}`);
    try {
      requireWindowsSnapshotRoot(root);
      renameSync(path, quarantine);
      requireWindowsSnapshotRoot(root);
      return quarantine;
    } catch (cause: unknown) {
      if (errorCode(cause) === "ENOENT") return null;
      if (errorCode(cause) !== "EEXIST") {
        throw new NativeArtifactLoadError("stale native snapshot could not be quarantined");
      }
    }
  }
  throw new NativeArtifactLoadError("stale native snapshot could not be quarantined");
}

function removeWindowsSnapshot(root: WindowsSnapshotRoot, path: string): void {
  if (snapshotDirectory(path) === null) return;
  if (!removeSnapshot(path)) {
    throw new NativeArtifactLoadError("stale native snapshot could not be reclaimed");
  }
  requireWindowsSnapshotRoot(root);
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause: unknown) {
    return errorCode(cause) !== "ESRCH";
  }
}

function ownerlessWindowsSnapshotActive(name: string): boolean {
  const pid = Number(name.slice(0, name.indexOf("-")));
  return Number.isSafeInteger(pid) && pid > 0 && processExists(pid);
}

function windowsSnapshotOwnerActive(
  owner: NativeSnapshotOwner,
  currentProcessStartedAt: string,
): boolean {
  if (owner.processStartedAt === null) return processExists(owner.pid);
  if (owner.pid === process.pid) return owner.processStartedAt === currentProcessStartedAt;
  const script = WINDOWS_PROCESS_LIFETIME_SCRIPT.replace("__PID__", String(owner.pid)).replace(
    "__STARTED_AT__",
    owner.processStartedAt,
  );
  const result = runWindowsPowerShell(script);
  if (result.status === 0) return true;
  if (result.status === 3) return false;
  return true;
}

function reclaimStaleWindowsSnapshotRoot(root: WindowsSnapshotRoot): void {
  const names = readWindowsSnapshotRoot(root).toSorted();
  for (const name of names) {
    const path = join(root.directory, name);
    if (SNAPSHOT_RECLAIM_NAME_PATTERN.test(name)) {
      const owner = authenticatedSnapshotOwner(path);
      if (owner !== null && windowsSnapshotOwnerActive(owner, root.processStartedAt)) continue;
      removeWindowsSnapshot(root, path);
      continue;
    }
    if (!SNAPSHOT_NAME_PATTERN.test(name)) continue;
    const owner = ownedSnapshot(path, name);
    if (owner !== null) {
      if (windowsSnapshotOwnerActive(owner, root.processStartedAt)) continue;
      const quarantine = quarantineSnapshot(root, path);
      if (quarantine === null) continue;
      const confirmed = authenticatedSnapshotOwner(quarantine);
      if (confirmed === null || !sameSnapshotOwner(confirmed, owner)) continue;
      removeWindowsSnapshot(root, quarantine);
      continue;
    }
    if (ownerlessWindowsSnapshotActive(name)) continue;
    const quarantine = quarantineSnapshot(root, path);
    if (quarantine === null) continue;
    removeWindowsSnapshot(root, quarantine);
  }
}

function liveWindowsSnapshotCount(root: WindowsSnapshotRoot): number {
  return readWindowsSnapshotRoot(root).reduce((count, name) => {
    if (!SNAPSHOT_NAME_PATTERN.test(name) && !SNAPSHOT_RECLAIM_NAME_PATTERN.test(name)) {
      return count;
    }
    const owner = authenticatedSnapshotOwner(join(root.directory, name));
    return owner !== null && windowsSnapshotOwnerActive(owner, root.processStartedAt)
      ? count + 1
      : count;
  }, 0);
}

export function reclaimStaleWindowsSnapshots(): void {
  const root = openWindowsSnapshotRoot();
  try {
    reclaimStaleWindowsSnapshotRoot(root);
  } finally {
    closeSync(root.descriptor);
  }
}

export function readVerifiedNativeArtifact(
  artifactPath: string,
  cell: string,
  descriptor: NativeArtifactDescriptor,
  failure: NativeArtifactLoadFailure,
): Uint8Array {
  let fileDescriptor: number;
  try {
    fileDescriptor = openSync(
      artifactPath,
      constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW),
    );
  } catch (cause: unknown) {
    if (errorCode(cause) === "ENOENT") {
      throw failure(
        "SYTUI_NATIVE_ARTIFACT_MISSING",
        `native artifact for ${cell} is missing; rebuild or install a package containing this cell`,
        artifactPath,
      );
    }
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `could not open the native artifact for integrity verification (${cause instanceof Error ? cause.message : "open failed"})`,
      artifactPath,
    );
  }
  try {
    return verifyArtifactIntegrity(artifactPath, descriptor, failure, fileDescriptor);
  } finally {
    closeSync(fileDescriptor);
  }
}

function writeSnapshotOwner(directory: string, token: string, processStartedAt: string): void {
  const identity = lstatSync(directory, { bigint: true });
  const owner: NativeSnapshotOwner = {
    device: identity.dev.toString(),
    inode: identity.ino.toString(),
    pid: process.pid,
    processStartedAt,
    schemaVersion: 2,
    token,
  };
  writeFileSync(join(directory, "owner.json"), JSON.stringify(owner), {
    flag: "wx",
    mode: 0o600,
  });
}

function createNativeArtifactSnapshot(
  bytes: Uint8Array,
  platform: NodeJS.Platform,
): NativeArtifactSnapshot {
  const windowsRoot = platform === "win32" ? openWindowsSnapshotRoot() : null;
  const root = windowsRoot?.directory ?? tmpdir();
  const token = randomBytes(16).toString("hex");
  const prefix = platform === "win32" ? `${process.pid}-${token}-` : "sytui-native-";
  let directory: string | null = null;
  let fileDescriptor: number | null = null;
  try {
    if (windowsRoot !== null) {
      reclaimStaleWindowsSnapshotRoot(windowsRoot);
      if (liveWindowsSnapshotCount(windowsRoot) >= SNAPSHOT_RECLAIM_LIMIT) {
        throw new NativeArtifactLoadError("native snapshot retention limit was reached");
      }
    }
    directory = mkdtempSync(join(root, prefix));
    if (windowsRoot !== null) requireWindowsSnapshotRoot(windowsRoot);
    const path = join(directory, "verified.node");
    writeFileSync(path, bytes, { flag: "wx", mode: platform === "win32" ? 0o600 : 0o400 });
    if (windowsRoot !== null) {
      writeSnapshotOwner(directory, token, windowsRoot.processStartedAt);
      requireWindowsSnapshotRoot(windowsRoot);
      if (liveWindowsSnapshotCount(windowsRoot) > SNAPSHOT_RECLAIM_LIMIT) {
        throw new NativeArtifactLoadError("native snapshot retention limit was reached");
      }
    }
    fileDescriptor = openSync(
      path,
      constants.O_RDONLY | (platform === "win32" ? 0 : constants.O_NOFOLLOW),
    );
    if (Buffer.compare(readFileSync(fileDescriptor), bytes) !== 0) {
      throw new NativeArtifactLoadError("native artifact snapshot verification failed");
    }
    if (windowsRoot !== null) requireWindowsSnapshotRoot(windowsRoot);
    return {
      directory,
      fileDescriptor,
      path,
      rootDescriptor: windowsRoot?.descriptor ?? null,
    };
  } catch (cause: unknown) {
    if (fileDescriptor !== null) closeSync(fileDescriptor);
    if (directory !== null) void removeSnapshot(directory);
    if (windowsRoot !== null) closeSync(windowsRoot.descriptor);
    throw cause;
  }
}

function descriptorLoadPath(platform: NodeJS.Platform, fileDescriptor: number): string | null {
  if (platform === "linux") return `/proc/self/fd/${fileDescriptor}`;
  return null;
}

export function loadVerifiedNativeArtifact(
  cacheKey: string,
  bytes: Uint8Array,
  options: NativeArtifactLoadOptions = {},
): unknown {
  const cached = mapGet(loadedNativeArtifacts, cacheKey);
  if (cached !== undefined) return cached;

  const platform = options.platform ?? process.platform;
  const descriptorPathAvailable = options.descriptorPathAvailable ?? existsSync;
  const snapshot = createNativeArtifactSnapshot(bytes, platform);
  const module: { exports: unknown } = { exports: {} };
  const descriptorPath = descriptorLoadPath(platform, snapshot.fileDescriptor);
  let retainSnapshot = false;
  try {
    const useDescriptor = descriptorPath !== null && descriptorPathAvailable(descriptorPath);
    if (useDescriptor) {
      unlinkSync(snapshot.path);
      rmdirSync(snapshot.directory);
      process.dlopen(module, descriptorPath);
    } else {
      try {
        process.dlopen(module, snapshot.path);
      } catch (cause: unknown) {
        if (platform === "linux" && descriptorPath !== null) {
          throw new NativeArtifactLoadError(
            "secure native loading requires /proc/self/fd or an executable OS temporary directory",
          );
        }
        throw cause;
      }
    }
    retainSnapshot = platform === "win32";
    mapSet(loadedNativeArtifacts, cacheKey, module.exports);
    return module.exports;
  } finally {
    closeSync(snapshot.fileDescriptor);
    if (snapshot.rootDescriptor !== null) closeSync(snapshot.rootDescriptor);
    if (!retainSnapshot) void removeSnapshot(snapshot.directory);
  }
}
