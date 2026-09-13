import { spawnSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { posix } from "node:path";

import {
  nodePermissionArgumentsFor,
  resolveNodeWorkerRuntime,
  resolveTrustedNodeWorkerRuntime,
  verifyNodeWorkerMetadata,
  type NodeWorkerIdentity,
  type NodeWorkerRuntime,
} from "./process-permission.ts";
import { decodeProcessOutput } from "./trusted-bytes.ts";

const PROCESS_PROBE_TIMEOUT_MS = 2_000;
const DARWIN_SHELL_PATHS = ["/bin/sh", "/bin/bash"] as const;

// Keep OpenSSL from probing a host config path outside the exact sandbox allowlist.
export interface DarwinProcessEnvironment {
  readonly [key: string]: string;
  readonly NODE_NO_WARNINGS: "1";
  readonly OPENSSL_CONF: "/dev/null";
  readonly PATH: "/usr/bin:/bin";
}

const DARWIN_PROCESS_ENVIRONMENT: DarwinProcessEnvironment = {
  NODE_NO_WARNINGS: "1",
  OPENSSL_CONF: "/dev/null",
  PATH: "/usr/bin:/bin",
};

export function darwinProcessEnvironment(): DarwinProcessEnvironment {
  return Object.freeze(detachDarwinProcessEnvironment());
}

/** Return a detached environment record for probes and process launch. */
export function trustedDarwinProcessEnvironment(): DarwinProcessEnvironment {
  return detachDarwinProcessEnvironment();
}

function detachDarwinProcessEnvironment(): DarwinProcessEnvironment {
  return {
    NODE_NO_WARNINGS: DARWIN_PROCESS_ENVIRONMENT.NODE_NO_WARNINGS,
    OPENSSL_CONF: DARWIN_PROCESS_ENVIRONMENT.OPENSSL_CONF,
    PATH: DARWIN_PROCESS_ENVIRONMENT.PATH,
  };
}

export interface DarwinProcessBoundary {
  readonly kind: "darwin-sandbox";
  readonly executable: "/usr/bin/sandbox-exec";
  readonly nodeExecutable: string;
  readonly nodeIdentity: NodeWorkerIdentity;
  readonly profile: string;
  readonly accounting: "shared-ps";
}

export function verifyDarwinProcessBoundary(
  nodeWorker: NodeWorkerRuntime | undefined = resolveTrustedNodeWorkerRuntime() ?? undefined,
): DarwinProcessBoundary | null {
  if (nodeWorker === undefined) return null;
  const permissionArguments = nodePermissionArgumentsFor(nodeWorker, {
    allowFsRead: ["/etc/hosts", "/sys/fs/cgroup"],
    allowChildProcess: true,
  });
  if (permissionArguments === null) return null;
  const profile = darwinSandboxProfile(nodeWorker.executable);
  const probe = spawnSync(
    "/usr/bin/sandbox-exec",
    [
      "-p",
      profile,
      "/bin/sh",
      "-c",
      'ulimit -s "$1" || exit 125; shift; exec "$@"',
      "sytui-boundary-probe",
      "1024",
      nodeWorker.executable,
      ...permissionArguments,
      "-e",
      AUTHORITY_PROBE_SOURCE,
    ],
    {
      cwd: "/",
      timeout: PROCESS_PROBE_TIMEOUT_MS,
      maxBuffer: 1_024,
      env: {
        ...trustedDarwinProcessEnvironment(),
        SYTUI_BOUNDARY_HOST_PID: String(process.pid),
      },
    },
  );
  if (
    probe.error !== undefined ||
    probe.status !== 0 ||
    decodeProcessOutput(probe.stdout) !== "contained"
  )
    return null;
  const processProbe = spawnSync(
    "/usr/bin/sandbox-exec",
    [
      "-p",
      profile,
      "/bin/sh",
      "-c",
      'ulimit -s "$1" || exit 125; shift; exec "$@"',
      "sytui-boundary-probe",
      "1024",
      nodeWorker.executable,
      ...permissionArguments,
      "-e",
      PROCESS_DENIAL_PROBE_SOURCE,
    ],
    {
      cwd: "/",
      timeout: PROCESS_PROBE_TIMEOUT_MS,
      maxBuffer: 1_024,
      env: {
        ...trustedDarwinProcessEnvironment(),
        SYTUI_BOUNDARY_HOST_PID: String(process.pid),
      },
    },
  );
  if (
    processProbe.error !== undefined ||
    processProbe.status !== 0 ||
    decodeProcessOutput(processProbe.stdout) !== "contained"
  ) {
    return null;
  }
  const accounting = spawnSync("/bin/ps", ["-o", "pid=,rss=", "-p", String(process.pid)], {
    timeout: PROCESS_PROBE_TIMEOUT_MS,
    maxBuffer: 1_024,
    env: { LC_ALL: "C", LANG: "C", PATH: "/usr/bin:/bin" },
  });
  if (accounting.error !== undefined || accounting.status !== 0) return null;
  try {
    const output = decodeProcessOutput(accounting.stdout);
    if (output === undefined) return null;
    const readings = parseResidentMemoryRows(output, [process.pid]);
    const residentBytes = readings.get(process.pid);
    if (residentBytes === undefined || residentBytes === null) return null;
  } catch {
    return null;
  }
  if (!verifyNodeWorkerMetadata(nodeWorker.executable, nodeWorker.identity)) return null;
  return {
    kind: "darwin-sandbox",
    executable: "/usr/bin/sandbox-exec",
    nodeExecutable: nodeWorker.executable,
    nodeIdentity: nodeWorker.identity,
    profile,
    accounting: "shared-ps",
  };
}

const AUTHORITY_PROBE_SOURCE = String.raw`
const fs = require("node:fs");
const net = require("node:net");
const osDenied = (error) => error !== null && ["EACCES", "EPERM", "ENOENT", "ENOTDIR", "ERR_ACCESS_DENIED"].includes(error.code);
let fsDeniedByOs = false;
try { fs.readFileSync("/etc/hosts", "utf8"); } catch (error) { fsDeniedByOs = osDenied(error); }
let cgroupDeniedByOs = false;
try { fs.readFileSync("/sys/fs/cgroup/cgroup.procs", "utf8"); } catch (error) { cgroupDeniedByOs = osDenied(error); }
let networkDone = false;
let networkDeniedByOs = false;
try {
  const socket = net.createConnection({ host: "192.0.2.1", port: 9 });
  socket.once("error", (error) => {
    networkDone = true;
    networkDeniedByOs = ["EACCES", "EHOSTUNREACH", "ENETUNREACH", "EPERM", "ERR_ACCESS_DENIED"].includes(error.code);
    socket.destroy();
  });
  socket.once("connect", () => { networkDone = true; socket.destroy(); });
  socket.setTimeout(250, () => { networkDone = true; socket.destroy(); });
} catch (error) { networkDone = true; networkDeniedByOs = osDenied(error); }
let unixSocketDone = false;
let unixSocketDeniedByOs = false;
try {
  const socket = net.createConnection({ path: "/run/sytui-component-boundary.sock" });
  socket.once("error", (error) => {
    unixSocketDone = true;
    unixSocketDeniedByOs = osDenied(error);
    socket.destroy();
  });
  socket.once("connect", () => { unixSocketDone = true; socket.destroy(); });
  socket.setTimeout(250, () => { unixSocketDone = true; socket.destroy(); });
} catch (error) { unixSocketDone = true; unixSocketDeniedByOs = osDenied(error); }
let hostProcessDeniedByOs = false;
const hostPid = Number(process.env.SYTUI_BOUNDARY_HOST_PID);
try { process.kill(hostPid, 0); } catch (error) { hostProcessDeniedByOs = ["EPERM", "ESRCH"].includes(error.code); }
setTimeout(() => {
  if (
    fsDeniedByOs &&
    cgroupDeniedByOs &&
    networkDone &&
    networkDeniedByOs &&
    unixSocketDone &&
    unixSocketDeniedByOs &&
    hostProcessDeniedByOs
  ) process.stdout.write("contained");
  else process.exitCode = 71;
 }, 350);
`;

const PROCESS_DENIAL_PROBE_SOURCE = String.raw`
const { spawnSync } = require("node:child_process");
try {
  const child = spawnSync(process.execPath, ["-e", ""]);
  if (["EACCES", "EPERM"].includes(child.error?.code)) process.stdout.write("contained");
  else process.exitCode = 71;
} catch (error) {
  if (["EACCES", "EPERM"].includes(error?.code)) process.stdout.write("contained");
  else process.exitCode = 71;
}
`;

export function darwinSandboxProfile(
  nodeExecutable: string = resolveNodeWorkerRuntime()?.executable ?? process.execPath,
  runtimeLibraries: readonly string[] = darwinRuntimeLibraries(nodeExecutable),
): string {
  // Apple /bin/sh is a selector/compatibility entry point that can dispatch
  // to Bash. Keep both exact names and their resolved aliases in the launch
  // allowlist; omitting Bash makes sandbox-exec deny the shell before Node
  // starts.
  const executables = [nodeExecutable, ...DARWIN_SHELL_PATHS].flatMap(darwinPathAliases);
  const readableFiles = [
    ...executables,
    "/private/var/select/sh",
    "/dev/null",
    "/dev/urandom",
    "/dev/random",
    "/dev/zero",
    "/dev/fd/3",
    ...runtimeLibraries,
  ];
  // The shell needs to read the root directory itself during startup. Keep
  // this as an exact literal; parent metadata grants are not directory reads.
  const readableDirectories = new Set<string>();
  const exactDirectoryReads = new Set<string>(["/"]);
  for (const path of readableFiles) {
    let parent = posix.dirname(path);
    while (true) {
      readableDirectories.add(parent);
      if (parent === "/") break;
      parent = posix.dirname(parent);
    }
  }
  const fileReadRules = [...readableFiles, ...exactDirectoryReads]
    .map((path) => `(literal ${JSON.stringify(path)})`)
    .join(" ");
  const metadataReadRules = [...readableDirectories]
    .toSorted((left, right) => left.length - right.length || left.localeCompare(right))
    .map((path) => `(literal ${JSON.stringify(path)})`)
    .join(" ");
  // dyld resolves symlinked libraries through descendant metadata; data stays exact-file.
  const runtimeMetadataRules = [...new Set(runtimeLibraries.map((path) => posix.dirname(path)))]
    .toSorted((left, right) => left.length - right.length || left.localeCompare(right))
    .map(
      (path) =>
        `(allow file-read-metadata (regex ${JSON.stringify(`^${escapePathForRegex(path)}/.*$`)}))`,
    );
  return [
    "(version 1)",
    "(deny default)",
    `(allow file-read* ${fileReadRules})`,
    `(allow file-read-metadata ${metadataReadRules})`,
    ...runtimeMetadataRules,
    "(allow sysctl-read)",
    "(deny network*)",
    "(deny process-fork)",
    "(deny process-exec)",
    `(allow process-exec ${executables.map((path) => `(literal ${JSON.stringify(path)})`).join(" ")})`,
  ].join(" ");
}

function darwinRuntimeLibraries(nodeExecutable: string): readonly string[] {
  const paths = new Set<string>();
  const pending = [nodeExecutable, ...DARWIN_SHELL_PATHS].flatMap(darwinPathAliases);
  const inspected = new Set<string>();
  while (pending.length > 0) {
    const executable = pending.pop();
    if (executable === undefined || inspected.has(executable)) continue;
    inspected.add(executable);
    for (const path of darwinDynamicLibraries(executable)) {
      for (const alias of darwinPathAliases(path)) {
        if (paths.has(alias)) continue;
        paths.add(alias);
        pending.push(alias);
      }
    }
  }
  return [...paths];
}

function darwinPathAliases(path: string): readonly string[] {
  try {
    const realPath = realpathSync(path);
    return realPath === path ? [path] : [path, realPath];
  } catch {
    return [path];
  }
}

function escapePathForRegex(path: string): string {
  return path.replaceAll(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
}

function darwinDynamicLibraries(executable: string): readonly string[] {
  const result = spawnSync("/usr/bin/otool", ["-L", executable], {
    timeout: PROCESS_PROBE_TIMEOUT_MS,
    maxBuffer: 16 * 1024,
  });
  if (result.error !== undefined || result.status !== 0) return [];
  const output = decodeProcessOutput(result.stdout);
  if (output === undefined) return [];
  return output
    .split(/\r?\n/u)
    .slice(1)
    .map((line) => /^\s+([^\s(]+)\s+\(/u.exec(line)?.[1])
    .map((path) => (path === undefined ? undefined : resolveDarwinLibrary(executable, path)))
    .filter((path): path is string => path !== undefined);
}

function resolveDarwinLibrary(executable: string, path: string): string | undefined {
  if (path.startsWith("/")) return path;
  const candidates = path.startsWith("@loader_path/")
    ? [posix.resolve(posix.dirname(executable), path.slice("@loader_path/".length))]
    : path.startsWith("@executable_path/")
      ? [posix.resolve(posix.dirname(executable), path.slice("@executable_path/".length))]
      : path.startsWith("@rpath/")
        ? darwinRpaths(executable).map((rpath) =>
            resolveDarwinRpath(rpath, executable, path.slice("@rpath/".length)),
          )
        : [];
  return candidates.find((candidate) => {
    try {
      statSync(candidate);
      return true;
    } catch {
      return false;
    }
  });
}

function darwinRpaths(executable: string): readonly string[] {
  const result = spawnSync("/usr/bin/otool", ["-l", executable], {
    timeout: PROCESS_PROBE_TIMEOUT_MS,
    maxBuffer: 32 * 1024,
  });
  if (result.error !== undefined || result.status !== 0) return [];
  const output = decodeProcessOutput(result.stdout);
  if (output === undefined) return [];
  return output
    .split(/\r?\n/u)
    .map((line) => /^\s+path\s+([^\s(]+)\s+\(/u.exec(line)?.[1])
    .filter((path): path is string => path !== undefined);
}

function resolveDarwinRpath(rpath: string, executable: string, library: string): string {
  if (rpath === "@loader_path") return posix.resolve(posix.dirname(executable), library);
  if (rpath === "@executable_path") {
    return posix.resolve(posix.dirname(executable), library);
  }
  if (rpath.startsWith("@loader_path/")) {
    return posix.resolve(posix.dirname(executable), rpath.slice("@loader_path/".length), library);
  }
  if (rpath.startsWith("@executable_path/")) {
    return posix.resolve(
      posix.dirname(executable),
      rpath.slice("@executable_path/".length),
      library,
    );
  }
  return posix.resolve(rpath, library);
}

function parseResidentMemoryRows(
  output: string,
  pids: readonly number[],
): Map<number, number | null> {
  const expected = new Set(pids);
  const readings = new Map<number, number | null>(pids.map((pid) => [pid, null]));
  for (const line of output.split(/\r?\n/u)) {
    if (line.trim() === "") continue;
    const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) {
      throw new Error("Component process RSS accounting returned an invalid row");
    }
    const pid = Number(match[1]);
    const kilobytes = Number(match[2]);
    if (!expected.has(pid) || readings.get(pid) !== null || !Number.isSafeInteger(kilobytes)) {
      throw new Error("Component process RSS accounting returned a duplicate or invalid row");
    }
    const bytes = kilobytes * 1_024;
    if (!Number.isSafeInteger(bytes)) {
      throw new Error("Component process RSS accounting returned an invalid value");
    }
    readings.set(pid, bytes);
  }
  return readings;
}
