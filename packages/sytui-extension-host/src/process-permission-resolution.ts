import {
  hostNodePermissionFlag,
  resolveNodeWorkerCandidates,
} from "./process-permission-environment.ts";
import type { NodePermissionOptions, NodeWorkerRuntime } from "./process-permission.ts";
import { attestNodeWorker } from "./process-permission-trust.ts";
import {
  detachNodeWorkerRuntime,
  freezeNodeWorkerRuntime,
} from "./process-permission-validation.ts";
import { initializePrivateRuntime } from "./private-runtime.ts";

let cachedNodeWorkerRuntime: NodeWorkerRuntime | null | undefined;

/** Resolve and attest the Node executable used for isolated Component workers. */
export function resolveNodeWorkerRuntime(): NodeWorkerRuntime | null {
  const runtime = resolveTrustedNodeWorkerRuntime();
  return runtime === null ? null : freezeNodeWorkerRuntime(runtime);
}

/** Resolve the private runtime record used by process-boundary verification and launch. */
export function resolveTrustedNodeWorkerRuntime(): NodeWorkerRuntime | null {
  if (process.platform !== "darwin" && process.platform !== "linux") return null;
  initializePrivateRuntime();
  if (cachedNodeWorkerRuntime !== undefined) {
    return cachedNodeWorkerRuntime === null
      ? null
      : detachNodeWorkerRuntime(cachedNodeWorkerRuntime);
  }
  let runtime: NodeWorkerRuntime | null = null;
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
