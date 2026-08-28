import { spawnSync } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";
import { decodeProcessOutput } from "./trusted-bytes.ts";

const NODE_WORKER_MIN_MAJOR = 22;
const NODE_WORKER_MAX_MAJOR = 25;
const NODE_WORKER_PROBE_TIMEOUT_MS = 2_000;
const NODE_WORKER_PROBE_MAX_BUFFER = 64 * 1024;
const NODE_WORKER_PATH = "node";
const NODE_WORKER_ENV = {
  NODE_NO_WARNINGS: "1",
  NODE_OPTIONS: "",
  PATH: "/usr/bin:/bin",
};
const NODE_WORKER_ATTESTATION_SOURCE = String.raw`
if (
  process.release?.name !== "node" ||
  typeof process.versions.node !== "string" ||
  !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(process.versions.node)
) {
  process.exitCode = 71;
} else {
  process.stdout.write("sytui-node-worker");
}
`;

export interface NodePermissionOptions {
  readonly allowFsRead?: readonly string[];
  readonly allowChildProcess?: boolean;
}

export interface NodeWorkerRuntime {
  readonly executable: string;
  readonly version: string;
  readonly permissionFlag: "--permission" | "--experimental-permission";
}

type CachedNodeWorkerRuntime = Readonly<{
  executable: string;
  version: string;
  permissionFlag: "--permission" | "--experimental-permission";
}>;

let cachedNodeWorkerRuntime: CachedNodeWorkerRuntime | null | undefined;

/** Resolve and attest the Node executable used for isolated Component workers. */
export function resolveNodeWorkerRuntime(): NodeWorkerRuntime | null {
  const runtime = resolveTrustedNodeWorkerRuntime();
  return runtime === null ? null : freezeNodeWorkerRuntime(runtime);
}

/** Resolve the private runtime record used by process-boundary verification and launch. */
export function resolveTrustedNodeWorkerRuntime(): NodeWorkerRuntime | null {
  if (process.platform !== "darwin" && process.platform !== "linux") return null;
  if (cachedNodeWorkerRuntime !== undefined) {
    return cachedNodeWorkerRuntime === null
      ? null
      : detachNodeWorkerRuntime(cachedNodeWorkerRuntime);
  }
  let runtime: CachedNodeWorkerRuntime | null = null;
  for (const candidate of resolveNodeWorkerCandidates()) {
    runtime = attestNodeWorker(candidate);
    if (runtime !== null) break;
  }
  cachedNodeWorkerRuntime = runtime;
  return runtime === null ? null : detachNodeWorkerRuntime(runtime);
}

export function nodePermissionArguments(
  options: NodePermissionOptions = {},
): readonly string[] | null {
  if (process.platform !== "darwin" && process.platform !== "linux") return null;
  const worker = resolveNodeWorkerRuntime();
  if (worker !== null) return nodePermissionArgumentsFor(worker, options);
  if (typeof process.versions.bun === "string") return null;
  const permissionFlag = hostNodePermissionFlag();
  return permissionFlag === null ? null : buildNodePermissionArguments(permissionFlag, options);
}

/** Build permission arguments from the privately attested runtime used for process launch. */
export function nodePermissionArgumentsForTrusted(
  options: NodePermissionOptions = {},
): readonly string[] | null {
  const worker = resolveTrustedNodeWorkerRuntime();
  return worker === null ? null : buildNodePermissionArguments(worker.permissionFlag, options);
}

export function nodePermissionArgumentsFor(
  worker: NodeWorkerRuntime,
  options: NodePermissionOptions = {},
): readonly string[] {
  return buildNodePermissionArguments(worker.permissionFlag, options);
}

function buildNodePermissionArguments(
  permissionFlag: "--permission" | "--experimental-permission",
  options: NodePermissionOptions,
): readonly string[] {
  const argumentsList = [permissionFlag, "--allow-fs-read=/dev/fd/3"];
  for (const path of options.allowFsRead ?? []) {
    argumentsList.push(`--allow-fs-read=${path}`);
  }
  if (options.allowChildProcess === true) argumentsList.push("--allow-child-process");
  return argumentsList;
}

function resolveNodeWorkerCandidates(): readonly string[] {
  if (typeof process.versions.bun !== "string") {
    const executable = normalizeExecutable(process.execPath);
    return executable === null ? [] : [executable];
  }
  const pathValue = process.env.PATH;
  if (typeof pathValue !== "string") return [];
  const candidates: string[] = [];
  for (const directory of pathValue.split(delimiter)) {
    const candidate = normalizeExecutable(
      resolve(directory.length === 0 ? "." : directory, NODE_WORKER_PATH),
    );
    if (candidate !== null && !candidates.includes(candidate)) candidates.push(candidate);
  }
  return candidates;
}

function normalizeExecutable(candidate: string): string | null {
  try {
    const executable = realpathSync(candidate);
    if (!statSync(executable).isFile()) return null;
    accessSync(executable, constants.X_OK);
    return executable;
  } catch {
    return null;
  }
}

function attestNodeWorker(executable: string): CachedNodeWorkerRuntime | null {
  const versionResult = spawnNode(executable, ["--version"]);
  if (versionResult.status !== 0 || versionResult.stdout === undefined) return null;
  const version = versionResult.stdout.trim().replace(/^v/u, "");
  const major = parseNodeMajor(version);
  if (major === null || major < NODE_WORKER_MIN_MAJOR || major >= NODE_WORKER_MAX_MAJOR) {
    return null;
  }
  const helpResult = spawnNode(executable, ["--help"]);
  if (helpResult.status !== 0) return null;
  const help = `${helpResult.stdout ?? ""}\n${helpResult.stderr ?? ""}`;
  const permissionFlag = hasNodeFlag(help, "--permission")
    ? "--permission"
    : hasNodeFlag(help, "--experimental-permission")
      ? "--experimental-permission"
      : null;
  if (
    permissionFlag === null ||
    !hasNodeFlag(help, "--allow-fs-read") ||
    !hasNodeFlag(help, "--allow-child-process") ||
    !hasNodeFlag(help, "--experimental-vm-modules")
  ) {
    return null;
  }
  const attestation = spawnNode(executable, [
    permissionFlag,
    "--allow-fs-read=/dev/null",
    "--allow-child-process",
    "--experimental-vm-modules",
    "--no-warnings",
    "-e",
    NODE_WORKER_ATTESTATION_SOURCE,
  ]);
  if (attestation.status !== 0 || attestation.stdout?.trim() !== "sytui-node-worker") {
    return null;
  }
  return { executable, version, permissionFlag };
}

function detachNodeWorkerRuntime(runtime: CachedNodeWorkerRuntime): NodeWorkerRuntime {
  return {
    executable: runtime.executable,
    version: runtime.version,
    permissionFlag: runtime.permissionFlag,
  };
}

function freezeNodeWorkerRuntime(runtime: NodeWorkerRuntime): NodeWorkerRuntime {
  return Object.freeze({
    executable: runtime.executable,
    version: runtime.version,
    permissionFlag: runtime.permissionFlag,
  });
}

function spawnNode(
  executable: string,
  argumentsList: readonly string[],
): { readonly status: number | null; readonly stdout?: string; readonly stderr?: string } {
  const result = spawnSync(executable, argumentsList, {
    cwd: "/",
    env: NODE_WORKER_ENV,
    timeout: NODE_WORKER_PROBE_TIMEOUT_MS,
    maxBuffer: NODE_WORKER_PROBE_MAX_BUFFER,
    windowsHide: true,
  });
  return {
    status: result.status,
    stdout: decodeProcessOutput(result.stdout),
    stderr: decodeProcessOutput(result.stderr),
  };
}

function parseNodeMajor(version: string): number | null {
  const match = /^(\d+)\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.exec(version);
  if (match?.[1] === undefined) return null;
  const major = Number(match[1]);
  return Number.isSafeInteger(major) ? major : null;
}

function hasNodeFlag(help: string, flag: string): boolean {
  return help
    .split(/\r?\n/u)
    .some((line) => new RegExp(`^\\s*${flag}(?:[=,\\s]|$)`, "u").test(line));
}

function hostNodePermissionFlag(): "--permission" | "--experimental-permission" | null {
  const flags = process.allowedNodeEnvironmentFlags;
  if (flags.has("--permission")) return "--permission";
  if (flags.has("--experimental-permission")) return "--experimental-permission";
  return null;
}
