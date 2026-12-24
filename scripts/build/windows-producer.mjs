import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const WINDOWS_MSVC_ROOTS = Object.freeze([
  "C:\\Program Files\\Microsoft Visual Studio",
  "C:\\Program Files (x86)\\Microsoft Visual Studio",
]);
const WINDOWS_SDK_ROOTS = Object.freeze([
  "C:\\Program Files (x86)\\Windows Kits\\10\\Lib",
  "C:\\Program Files\\Windows Kits\\10\\Lib",
]);
const VERSION_PATTERN = /^\d+(?:\.\d+){2,3}$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

export function windowsProducerLibraryEnvironment(windowsProducer) {
  return windowsProducer === null || windowsProducer === undefined
    ? {}
    : { LIB: windowsProducer.libraryDirectories.join(";") };
}

export function windowsProducerExecutableEnvironment(toolchain, windowsProducer) {
  return windowsProducer === null || windowsProducer === undefined
    ? {}
    : {
        COMSPEC: "C:\\Windows\\System32\\cmd.exe",
        PATH: [
          toolchain.binDirectory,
          windowsProducer.binDirectory,
          ...windowsProducer.systemDirectories,
        ].join(";"),
        PATHEXT: ".COM;.EXE;.BAT;.CMD",
        SystemRoot: "C:\\Windows",
        VSLANG: "1033",
        WINDIR: "C:\\Windows",
      };
}

function fail(message, cause) {
  throw new Error(
    `SYTUI_NATIVE_LINKER_UNTRUSTED: ${message}`,
    cause === undefined ? {} : { cause },
  );
}

function compareOrdinal(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareVersions(left, right) {
  const leftParts = left.split(".").map(Number);
  const rightParts = right.split(".").map(Number);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const order = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (order !== 0) return order;
  }
  return 0;
}

function isMissing(error) {
  return error?.code === "ENOENT";
}

function canonicalPath(path) {
  try {
    const metadata = lstatSync(path);
    if (metadata.isSymbolicLink()) fail(`producer input is a symbolic link: ${path}`);
    const canonical = realpathSync(path);
    if (resolve(canonical).toLowerCase() !== resolve(path).toLowerCase()) {
      fail(`producer input traverses a reparse point: ${path}`);
    }
    return { canonical, metadata };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("SYTUI_NATIVE_LINKER_UNTRUSTED:")) {
      throw error;
    }
    return fail(`producer input cannot be inspected: ${path}`, error);
  }
}

function existingDirectory(path) {
  try {
    const metadata = lstatSync(path);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) return false;
    return resolve(realpathSync(path)).toLowerCase() === resolve(path).toLowerCase();
  } catch (error) {
    if (isMissing(error)) return false;
    return fail(`producer directory cannot be inspected: ${path}`, error);
  }
}

function directoryNames(path) {
  if (!existingDirectory(path)) return [];
  try {
    return readdirSync(path)
      .filter((name) => existingDirectory(join(path, name)))
      .toSorted(compareOrdinal);
  } catch (error) {
    return fail(`producer directory cannot be read: ${path}`, error);
  }
}

function discoverMsvcToolsets(roots) {
  const toolsets = [];
  for (const root of roots) {
    for (const productLine of directoryNames(root)) {
      const productLineRoot = join(root, productLine);
      for (const product of directoryNames(productLineRoot)) {
        const toolsRoot = join(productLineRoot, product, "VC", "Tools", "MSVC");
        for (const version of directoryNames(toolsRoot)) {
          if (VERSION_PATTERN.test(version)) toolsets.push(join(toolsRoot, version));
        }
      }
    }
  }
  return toolsets;
}

function discoverSdkVersions(roots) {
  const versions = [];
  for (const root of roots) {
    for (const version of directoryNames(root)) {
      if (VERSION_PATTERN.test(version)) versions.push(join(root, version));
    }
  }
  return versions;
}

function latestCompleteRoot(paths, required, label) {
  const complete = paths.filter((path) =>
    required.every((requiredPath) => {
      try {
        return lstatSync(join(path, requiredPath)).isFile();
      } catch (error) {
        if (isMissing(error)) return false;
        return fail(`${label} input cannot be inspected: ${join(path, requiredPath)}`, error);
      }
    }),
  );
  complete.sort((left, right) => {
    const versionOrder = compareVersions(basename(right), basename(left));
    return versionOrder === 0 ? compareOrdinal(left, right) : versionOrder;
  });
  const selected = complete[0];
  if (selected === undefined) fail(`no complete ${label} installation is available`);
  canonicalPath(selected);
  return selected;
}

function digestFile(path, logicalPath) {
  const bytes = readFileSync(path);
  return Object.freeze({
    path: logicalPath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
  });
}

function producerDigest(files) {
  const hash = createHash("sha256");
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\0${String(file.bytes)}\0`);
  return hash.digest("hex");
}

const SIGNATURE_SCRIPT = String.raw`
$ErrorActionPreference = "Stop"
$policy = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("__POLICY__")) | ConvertFrom-Json
$path = $policy.path
$signature = Get-AuthenticodeSignature -LiteralPath $path
if ($signature.Status -ne [Management.Automation.SignatureStatus]::Valid) { exit 3 }
$certificate = $signature.SignerCertificate
$eku = @($certificate.Extensions | Where-Object { $_.Oid.Value -eq "2.5.29.37" })
if ($eku.Count -ne 1 -or -not @($eku[0].EnhancedKeyUsages | ForEach-Object { $_.Value }).Contains($policy.eku)) { exit 4 }
$chain = [Security.Cryptography.X509Certificates.X509Chain]::new()
$chain.ChainPolicy.RevocationMode = [Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
if (-not $chain.Build($certificate)) { exit 5 }
$root = $chain.ChainElements[$chain.ChainElements.Count - 1].Certificate
if ($root.Subject -ne $root.Issuer) { exit 6 }
$sha256 = [Security.Cryptography.SHA256]::Create()
$signerSha256 = ($sha256.ComputeHash($certificate.RawData) | ForEach-Object { $_.ToString("x2") }) -join ""
$rootSha256 = ($sha256.ComputeHash($root.RawData) | ForEach-Object { $_.ToString("x2") }) -join ""
if (-not @($policy.rootSha256).Contains($rootSha256)) { exit 7 }
[Console]::Out.Write((@{
  subject = $certificate.Subject
  signerSha256 = $signerSha256
  rootSha256 = $rootSha256
} | ConvertTo-Json -Compress))
`;

function runPowerShell(script) {
  const powershell = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  // PowerShell 7 hands down a module path under which Windows PowerShell cannot load its own
  // modules, so signature checks report intact files as unsigned.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "psmodulepath"),
  );
  return spawnSync(
    powershell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    { encoding: "utf8", env, timeout: 30_000, windowsHide: true },
  );
}

function microsoftSignature(path, policy) {
  const encodedPolicy = Buffer.from(JSON.stringify({ path, ...policy }), "utf8").toString("base64");
  const script = SIGNATURE_SCRIPT.replace("__POLICY__", encodedPolicy);
  const result = runPowerShell(script);
  let signature;
  try {
    signature = JSON.parse(result.stdout.trim());
  } catch {
    signature = null;
  }
  // The script reports its verdicts as exit codes 2 and up. Anything else is a failed call, which
  // says nothing about the file.
  const judged = result.error === undefined && (result.status >= 2 || signature !== null);
  const stderr = result.stderr?.trim();
  const detail = `(exit ${result.status}${stderr ? `: ${stderr}` : ""})`;
  if (!judged) {
    fail(`Microsoft signature could not be checked: ${path} ${detail}`, result.error);
  }
  if (
    result.status !== 0 ||
    typeof signature.subject !== "string" ||
    !SHA256_PATTERN.test(signature.signerSha256 ?? "") ||
    !policy.rootSha256.includes(signature.rootSha256)
  ) {
    fail(`Microsoft signature is invalid: ${path} ${detail}`, result.error);
  }
  return signature;
}

function assertPeMachine(path, expected) {
  const bytes = readFileSync(path);
  if (bytes.byteLength < 70 || bytes.toString("ascii", 0, 2) !== "MZ") {
    fail(`producer executable has no PE header: ${path}`);
  }
  const offset = bytes.readUInt32LE(60);
  if (
    offset + 6 > bytes.byteLength ||
    bytes.toString("binary", offset, offset + 4) !== "PE\0\0" ||
    bytes.readUInt16LE(offset + 4) !== expected
  ) {
    fail(`producer executable architecture is invalid: ${path}`);
  }
}

function assertArchiveMachine(path, expected) {
  const bytes = readFileSync(path);
  if (bytes.toString("ascii", 0, 8) !== "!<arch>\n") {
    fail(`producer library is not a COFF archive: ${path}`);
  }
  let offset = 8;
  let recognized = 0;
  while (offset + 60 <= bytes.byteLength) {
    const size = Number(bytes.toString("ascii", offset + 48, offset + 58).trim());
    const start = offset + 60;
    if (!Number.isSafeInteger(size) || size < 0 || start + size > bytes.byteLength) {
      fail(`producer library archive is malformed: ${path}`);
    }
    if (size >= 8) {
      const signature1 = bytes.readUInt16LE(start);
      const signature2 = bytes.readUInt16LE(start + 2);
      const machine =
        signature1 === 0 && signature2 === 0xffff ? bytes.readUInt16LE(start + 6) : signature1;
      if (machine === 0x8664 || machine === 0xaa64) {
        recognized += 1;
        if (machine !== expected) fail(`producer library architecture is invalid: ${path}`);
      }
    }
    offset = start + size + (size % 2);
  }
  if (recognized === 0) fail(`producer library has no COFF objects: ${path}`);
}

function makeTreeReadOnly(path) {
  const metadata = lstatSync(path);
  if (metadata.isDirectory()) {
    for (const name of readdirSync(path)) makeTreeReadOnly(join(path, name));
    chmodSync(path, 0o500);
  } else {
    chmodSync(path, 0o400);
  }
}

function makeTreeRemovable(path) {
  const metadata = lstatSync(path);
  if (metadata.isDirectory()) {
    chmodSync(path, 0o700);
    for (const name of readdirSync(path)) makeTreeRemovable(join(path, name));
  } else {
    chmodSync(path, 0o600);
  }
}

const FILE_GUARD_SCRIPT = String.raw`
$ErrorActionPreference = "Stop"
$value = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:SYTUI_WINDOWS_GUARD_PAYLOAD)) | ConvertFrom-Json
$streams = [Collections.Generic.List[IO.FileStream]]::new()
try {
  foreach ($path in $value.paths) {
    $streams.Add([IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read))
  }
  [IO.File]::WriteAllText($value.ready, $PID.ToString([Globalization.CultureInfo]::InvariantCulture))
  while (-not [IO.File]::Exists($value.stop)) {
    try { [void][Diagnostics.Process]::GetProcessById($value.owner) } catch { break }
    Start-Sleep -Milliseconds 50
  }
} finally {
  foreach ($stream in $streams) { $stream.Dispose() }
  [IO.File]::WriteAllText($value.exited, "closed")
}
`;

export function lockWindowsProducerFiles(
  paths,
  { platform = process.platform, temporaryRoot = tmpdir() } = {},
) {
  if (platform !== "win32") fail("Windows producer file locking requires Windows");
  const controlRoot = mkdtempSync(join(temporaryRoot, "sytui-windows-producer-guard-"));
  const ready = join(controlRoot, "ready");
  const stop = join(controlRoot, "stop");
  const exited = join(controlRoot, "exited");
  const value = Buffer.from(
    JSON.stringify({ exited, owner: process.pid, paths, ready, stop }),
    "utf8",
  ).toString("base64");
  const guard = Buffer.from(FILE_GUARD_SCRIPT, "utf16le").toString("base64");
  const launchValue = Buffer.from(
    JSON.stringify({ guard, payload: value, ready }),
    "utf8",
  ).toString("base64");
  const launcher = String.raw`
$ErrorActionPreference = "Stop"
$value = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("${launchValue}")) | ConvertFrom-Json
$powershell = "C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
$env:SYTUI_WINDOWS_GUARD_PAYLOAD = $value.payload
$process = Start-Process $powershell -ArgumentList @("-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", $value.guard) -WindowStyle Hidden -PassThru
$env:SYTUI_WINDOWS_GUARD_PAYLOAD = $null
$deadline = [DateTime]::UtcNow.AddSeconds(20)
while (-not [IO.File]::Exists($value.ready)) {
  if ($process.HasExited -or [DateTime]::UtcNow -ge $deadline) { exit 8 }
  Start-Sleep -Milliseconds 25
}
[Console]::Out.Write($process.Id.ToString([Globalization.CultureInfo]::InvariantCulture))
  `;
  const launched = runPowerShell(launcher);
  const output = typeof launched.stdout === "string" ? launched.stdout.trim() : "";
  const pid = Number(output);
  if (
    launched.error !== undefined ||
    launched.status !== 0 ||
    !Number.isSafeInteger(pid) ||
    pid < 1
  ) {
    rmSync(controlRoot, { force: true, recursive: true });
    fail(
      `producer snapshot file guard could not be started (${launched.error?.message ?? launched.stderr ?? "invalid response"})`,
      launched.error,
    );
  }
  const assertHeld = () => {
    try {
      process.kill(pid, 0);
    } catch {
      fail("producer snapshot file guard exited early");
    }
    if (existsSync(exited)) fail("producer snapshot file guard exited early");
  };
  const release = () => {
    if (!existsSync(controlRoot)) return;
    writeFileSync(stop, "stop");
    const releaseValue = Buffer.from(JSON.stringify({ exited, pid }), "utf8").toString("base64");
    const wait = runPowerShell(String.raw`
$value = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("${releaseValue}")) | ConvertFrom-Json
$deadline = [DateTime]::UtcNow.AddSeconds(5)
while (-not [IO.File]::Exists($value.exited) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 25 }
if (-not [IO.File]::Exists($value.exited)) { Stop-Process -Id $value.pid -Force; exit 9 }
`);
    if (wait.error !== undefined || (wait.status !== 0 && wait.status !== 9)) {
      fail("producer snapshot file guard could not be stopped", wait.error);
    }
    rmSync(controlRoot, { force: true, recursive: true });
  };
  return Object.freeze({ assertHeld, pid, release });
}

function stableFileIdentity(path) {
  const metadata = lstatSync(path, { bigint: true });
  if (!metadata.isFile() || metadata.isSymbolicLink())
    fail(`producer input is not stable: ${path}`);
  return Object.freeze({ dev: metadata.dev.toString(), ino: metadata.ino.toString() });
}

function copyAuthenticatedFile(source, destination, logicalPath) {
  const initial = canonicalPath(source).metadata;
  if (!initial.isFile()) fail(`producer input is not a regular file: ${source}`);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
  const sourceRecord = digestFile(source, logicalPath);
  const destinationRecord = digestFile(destination, logicalPath);
  const final = canonicalPath(source).metadata;
  if (
    initial.size !== final.size ||
    sourceRecord.sha256 !== destinationRecord.sha256 ||
    sourceRecord.bytes !== destinationRecord.bytes
  ) {
    fail(`producer input changed while it was copied: ${source}`);
  }
  return {
    destinationIdentity: stableFileIdentity(destination),
    destinationRecord,
    source,
    sourceIdentity: stableFileIdentity(source),
    sourceRecord,
  };
}

function requiredPaths(configuration, target) {
  return {
    msvc: [
      ...configuration.driverFiles.map((name) => join("bin", target.host, target.arch, name)),
      ...configuration.msvcLibraries.map((name) => join("lib", target.arch, name)),
    ],
    sdk: [
      ...configuration.sdkUmLibraries.map((name) => join("um", target.arch, name)),
      ...configuration.sdkUcrtLibraries.map((name) => join("ucrt", target.arch, name)),
    ],
  };
}

function sourceFiles(toolsetRoot, sdkRoot, configuration, target) {
  const files = [];
  for (const name of configuration.driverFiles) {
    files.push({
      logicalPath: `bin/${name}`,
      signed: true,
      source: join(toolsetRoot, "bin", target.host, target.arch, name),
    });
  }
  for (const name of configuration.msvcLibraries) {
    files.push({
      logicalPath: `lib/msvc/${name}`,
      signed: false,
      source: join(toolsetRoot, "lib", target.arch, name),
    });
  }
  for (const name of configuration.sdkUmLibraries) {
    files.push({
      logicalPath: `lib/um/${name}`,
      signed: false,
      source: join(sdkRoot, "um", target.arch, name),
    });
  }
  for (const name of configuration.sdkUcrtLibraries) {
    files.push({
      logicalPath: `lib/ucrt/${name}`,
      signed: false,
      source: join(sdkRoot, "ucrt", target.arch, name),
    });
  }
  return files.toSorted((left, right) => compareOrdinal(left.logicalPath, right.logicalPath));
}

function prepareLinkAudit(targetRoot) {
  const root = join(targetRoot, "sytui-link-repro");
  rmSync(root, { force: true, recursive: true });
  mkdirSync(root, { recursive: true });
  return Object.freeze({ root, rustcArgument: `/LINKREPRO:${root}` });
}

function verifyLinkAudit(audit, producer, environment) {
  const expected = producer.identity.files.filter(({ path }) => path.startsWith("lib/"));
  const actualNames = readdirSync(audit.root)
    .filter((name) => name.toLowerCase().endsWith(".lib"))
    .toSorted(compareOrdinal);
  const expectedNames = expected.map(({ path }) => basename(path)).toSorted(compareOrdinal);
  if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames)) {
    fail("LINK_REPRO library closure differs from the authenticated producer");
  }
  for (const record of expected) {
    const actual = digestFile(join(audit.root, basename(record.path)), record.path);
    if (JSON.stringify(actual) !== JSON.stringify(record)) {
      fail(`LINK_REPRO library changed after authentication: ${record.path}`);
    }
  }
  const response = join(audit.root, "link.rsp");
  canonicalPath(response);
  const replay = spawnSync(
    producer.linker,
    ["@link.rsp", "/VERBOSE:LIB", "/OUT:sytui-audit.dll", "/IMPLIB:sytui-audit.lib"],
    {
      cwd: audit.root,
      encoding: "utf8",
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  producer.assertUnchanged();
  if (replay.error !== undefined || replay.status !== 0) {
    fail("authenticated LINK_REPRO replay failed", replay.error);
  }
  const searched = new Set();
  for (const match of replay.stdout.matchAll(/Searching\s+([^\r\n]+?\.lib):/giu)) {
    const name = match[1].split(/[\\/]/u).at(-1)?.toLowerCase();
    if (name !== undefined) searched.add(name);
  }
  if (
    JSON.stringify([...searched].toSorted(compareOrdinal)) !==
    JSON.stringify(expectedNames.map((name) => name.toLowerCase()).toSorted(compareOrdinal))
  ) {
    fail("LINK /VERBOSE:LIB closure differs from the authenticated producer");
  }
}

function assertCopiedFilesUnchanged(copied, snapshotRoot) {
  for (const {
    destinationIdentity,
    destinationRecord,
    source,
    sourceIdentity,
    sourceRecord,
  } of copied) {
    const snapshotPath = join(snapshotRoot, ...destinationRecord.path.split("/"));
    let actualSnapshot;
    let actualSource;
    try {
      if (
        !canonicalPath(snapshotPath).metadata.isFile() ||
        !canonicalPath(source).metadata.isFile() ||
        JSON.stringify(stableFileIdentity(snapshotPath)) !== JSON.stringify(destinationIdentity) ||
        JSON.stringify(stableFileIdentity(source)) !== JSON.stringify(sourceIdentity)
      ) {
        fail(`producer input is not a regular file: ${destinationRecord.path}`);
      }
      actualSnapshot = digestFile(snapshotPath, destinationRecord.path);
      actualSource = digestFile(source, sourceRecord.path);
    } catch (error) {
      fail(`producer input cannot be reverified: ${destinationRecord.path}`, error);
    }
    if (
      JSON.stringify(actualSnapshot) !== JSON.stringify(destinationRecord) ||
      JSON.stringify(actualSource) !== JSON.stringify(sourceRecord)
    ) {
      fail(`producer input changed after authentication: ${destinationRecord.path}`);
    }
  }
}

export function snapshotWindowsMsvcProducer({
  cell,
  configuration,
  platform = process.platform,
  temporaryRoot = tmpdir(),
  msvcRoots = WINDOWS_MSVC_ROOTS,
  sdkRoots = WINDOWS_SDK_ROOTS,
  authenticateFile = microsoftSignature,
  lockSnapshot = lockWindowsProducerFiles,
} = {}) {
  const target = configuration?.targets?.[cell?.target];
  if (target === undefined) return null;
  if (platform !== "win32") fail(`Windows MSVC target ${cell.target} requires a Windows host`);

  const paths = requiredPaths(configuration, target);
  const toolsetRoot = latestCompleteRoot(
    discoverMsvcToolsets(msvcRoots),
    paths.msvc,
    "MSVC toolset",
  );
  const sdkRoot = latestCompleteRoot(discoverSdkVersions(sdkRoots), paths.sdk, "Windows SDK");
  const snapshotRoot = mkdtempSync(join(temporaryRoot, "sytui-windows-producer-"));
  const copied = [];
  let guard;
  try {
    const signatures = [];
    for (const file of sourceFiles(toolsetRoot, sdkRoot, configuration, target)) {
      const destination = join(snapshotRoot, ...file.logicalPath.split("/"));
      const record = copyAuthenticatedFile(file.source, destination, file.logicalPath);
      copied.push(record);
      if (file.signed) assertPeMachine(destination, target.machine);
      else assertArchiveMachine(destination, target.machine);
      if (file.signed) {
        const signature = authenticateFile(destination, configuration.codeSigning);
        if (!configuration.codeSigning.rootSha256.includes(signature.rootSha256)) {
          fail(`producer input has an untrusted root: ${file.source}`);
        }
        signatures.push(Object.freeze({ path: file.logicalPath, ...signature }));
      }
    }
    const files = Object.freeze(copied.map(({ destinationRecord }) => destinationRecord));
    const identity = Object.freeze({
      kind: "windows-msvc",
      targetArch: target.arch,
      toolsetVersion: basename(toolsetRoot),
      sdkVersion: basename(sdkRoot),
      signatures: Object.freeze(signatures),
      files,
      sha256: producerDigest(files),
    });
    makeTreeReadOnly(snapshotRoot);
    guard = lockSnapshot(
      copied.map(({ destinationRecord }) =>
        join(snapshotRoot, ...destinationRecord.path.split("/")),
      ),
      { platform, temporaryRoot },
    );
    const assertUnchanged = () => {
      guard.assertHeld();
      assertCopiedFilesUnchanged(copied, snapshotRoot);
    };
    const cleanup = () => {
      guard.release();
      if (!existsSync(snapshotRoot)) return;
      makeTreeRemovable(snapshotRoot);
      rmSync(snapshotRoot, { force: true, recursive: true });
    };
    return Object.freeze({
      assertUnchanged,
      binDirectory: join(snapshotRoot, "bin"),
      cleanup,
      dumpbin: join(snapshotRoot, "bin", "dumpbin.exe"),
      identity,
      libraryDirectories: Object.freeze(
        ["lib/msvc", "lib/um", "lib/ucrt"].map((path) => join(snapshotRoot, ...path.split("/"))),
      ),
      linker: join(snapshotRoot, "bin", "link.exe"),
      prepareLinkAudit,
      root: snapshotRoot,
      systemDirectories: Object.freeze(["C:\\Windows\\System32", "C:\\Windows"]),
      verifyLinkAudit(audit, environment) {
        verifyLinkAudit(audit, this, environment);
      },
    });
  } catch (error) {
    guard?.release();
    if (existsSync(snapshotRoot)) {
      makeTreeRemovable(snapshotRoot);
      rmSync(snapshotRoot, { force: true, recursive: true });
    }
    throw error;
  }
}
