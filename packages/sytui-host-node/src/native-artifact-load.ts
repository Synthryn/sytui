import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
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
import { join } from "node:path";

import {
  verifyArtifactIntegrity,
  type NativeArtifactDescriptor,
  type NativeArtifactErrorCode,
} from "./native-artifact.ts";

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
  readonly schemaVersion: 1;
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
}

const loadedNativeArtifacts = new Map<string, unknown>();
const SNAPSHOT_RECLAIM_LIMIT = 64;
const SNAPSHOT_TOKEN_PATTERN = /^[a-f0-9]{32}$/u;
const SNAPSHOT_SUFFIX_PATTERN = /^[A-Za-z0-9_-]{6}$/u;
const WINDOWS_SNAPSHOT_ACL_SCRIPT = String.raw`
$ErrorActionPreference = "Stop"
$path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("__PATH__"))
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
$actual = $directory.GetAccessControl(
  [Security.AccessControl.AccessControlSections]::Owner -bor [Security.AccessControl.AccessControlSections]::Access
)
$rules = @($actual.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]))
if (
  -not $actual.AreAccessRulesProtected -or
  -not $actual.GetOwner([Security.Principal.SecurityIdentifier]).Equals($sid) -or
  $rules.Count -ne 1
) { exit 10 }
$rule = $rules[0]
if (
  -not $rule.IdentityReference.Equals($sid) -or
  $rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
  $rule.FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl -or
  $rule.InheritanceFlags -ne $inheritance -or
  $rule.PropagationFlags -ne [Security.AccessControl.PropagationFlags]::None -or
  $rule.IsInherited
) { exit 11 }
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

function windowsSnapshotRoot(): string {
  const packageIdentity = createHash("sha256")
    .update(import.meta.url)
    .digest("hex")
    .slice(0, 16);
  return join(tmpdir(), `sytui-native-${packageIdentity}`);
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

function ensureWindowsSnapshotRoot(root: string): void {
  const encodedPath = Buffer.from(root, "utf8").toString("base64");
  const script = WINDOWS_SNAPSHOT_ACL_SCRIPT.replace("__PATH__", encodedPath);
  const encodedScript = Buffer.from(script, "utf16le").toString("base64");
  const result = spawnSync(
    windowsPowerShell(),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodedScript],
    { encoding: "utf8", timeout: 10_000, windowsHide: true },
  );
  if (result.error !== undefined || result.status !== 0) {
    throw new NativeArtifactLoadError("native snapshot root is not owner-only");
  }
}

function ensureSnapshotRoot(root: string): void {
  if (process.platform === "win32") ensureWindowsSnapshotRoot(root);
  else mkdirSync(root, { mode: 0o700, recursive: true });
  const identity = lstatSync(root);
  if (!identity.isDirectory() || identity.isSymbolicLink()) {
    throw new NativeArtifactLoadError("native snapshot root identity is invalid");
  }
}

function snapshotOwner(path: string): NativeSnapshotOwner | null {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(path, "owner.json"), "utf8")) as unknown;
  } catch {
    return null;
  }
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 5 ||
    value.schemaVersion !== 1 ||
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
  return {
    device: value.device,
    inode: value.inode,
    pid: value.pid,
    schemaVersion: 1,
    token: value.token,
  };
}

function ownedSnapshot(path: string, name: string): NativeSnapshotOwner | null {
  const owner = snapshotOwner(path);
  if (owner === null) return null;
  const suffix = name.slice(`${owner.pid}-${owner.token}-`.length);
  let identity: ReturnType<typeof lstatSync>;
  try {
    identity = lstatSync(path, { bigint: true });
  } catch {
    return null;
  }
  return name.startsWith(`${owner.pid}-${owner.token}-`) &&
    SNAPSHOT_SUFFIX_PATTERN.test(suffix) &&
    identity.isDirectory() &&
    identity.dev.toString() === owner.device &&
    identity.ino.toString() === owner.inode
    ? owner
    : null;
}

function sameSnapshotOwner(left: NativeSnapshotOwner, right: NativeSnapshotOwner): boolean {
  return (
    left.device === right.device &&
    left.inode === right.inode &&
    left.pid === right.pid &&
    left.token === right.token
  );
}

function quarantineSnapshot(root: string, path: string): string | null {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const quarantine = join(root, `.reclaim-${randomBytes(16).toString("hex")}`);
    try {
      renameSync(path, quarantine);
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

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause: unknown) {
    return errorCode(cause) !== "ESRCH";
  }
}

export function reclaimStaleWindowsSnapshots(root = windowsSnapshotRoot()): void {
  if (!existsSync(root)) return;
  ensureSnapshotRoot(root);
  const names = readdirSync(root).toSorted().slice(0, SNAPSHOT_RECLAIM_LIMIT);
  for (const name of names) {
    const path = join(root, name);
    const owner = ownedSnapshot(path, name);
    if (owner === null || processExists(owner.pid)) continue;
    const quarantine = quarantineSnapshot(root, path);
    if (quarantine === null) continue;
    const confirmed = ownedSnapshot(quarantine, name);
    if (confirmed === null || !sameSnapshotOwner(confirmed, owner)) continue;
    if (!removeSnapshot(quarantine)) {
      throw new NativeArtifactLoadError("stale native snapshot could not be reclaimed");
    }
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

function writeSnapshotOwner(directory: string, token: string): void {
  const identity = lstatSync(directory, { bigint: true });
  const owner: NativeSnapshotOwner = {
    device: identity.dev.toString(),
    inode: identity.ino.toString(),
    pid: process.pid,
    schemaVersion: 1,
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
  const root = platform === "win32" ? windowsSnapshotRoot() : tmpdir();
  if (platform === "win32") {
    ensureSnapshotRoot(root);
    reclaimStaleWindowsSnapshots(root);
    if (readdirSync(root).length >= SNAPSHOT_RECLAIM_LIMIT) {
      throw new NativeArtifactLoadError("native snapshot retention limit was reached");
    }
  }
  const token = randomBytes(16).toString("hex");
  const prefix = platform === "win32" ? `${process.pid}-${token}-` : "sytui-native-";
  const directory = mkdtempSync(join(root, prefix));
  const path = join(directory, "verified.node");
  let fileDescriptor: number | null = null;
  try {
    if (platform === "win32" && readdirSync(root).length > SNAPSHOT_RECLAIM_LIMIT) {
      throw new NativeArtifactLoadError("native snapshot retention limit was reached");
    }
    writeFileSync(path, bytes, { flag: "wx", mode: platform === "win32" ? 0o600 : 0o400 });
    if (platform === "win32") writeSnapshotOwner(directory, token);
    fileDescriptor = openSync(
      path,
      constants.O_RDONLY | (platform === "win32" ? 0 : constants.O_NOFOLLOW),
    );
    if (Buffer.compare(readFileSync(fileDescriptor), bytes) !== 0) {
      throw new NativeArtifactLoadError("native artifact snapshot verification failed");
    }
    return { directory, fileDescriptor, path };
  } catch (cause: unknown) {
    if (fileDescriptor !== null) closeSync(fileDescriptor);
    void removeSnapshot(directory);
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
  const cached = loadedNativeArtifacts.get(cacheKey);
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
    loadedNativeArtifacts.set(cacheKey, module.exports);
    return module.exports;
  } finally {
    closeSync(snapshot.fileDescriptor);
    if (!retainSnapshot) void removeSnapshot(snapshot.directory);
  }
}
