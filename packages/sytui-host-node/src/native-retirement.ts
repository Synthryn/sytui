import { NativeLoaderError } from "./native-loader-error.ts";
import type {
  NativeEntryRemovalRequest,
  NativeRetirementRequest,
  NativeRetirementResult,
} from "./native-retirement-types.ts";

const RETIREMENT_OUTCOMES = new Set<string>([
  "retired",
  "removed",
  "missing",
  "retryable",
  "preserved",
  "conflict",
  "unsupported",
]);

function isRetirementOutcome(value: unknown): value is NativeRetirementResult["outcome"] {
  return typeof value === "string" && RETIREMENT_OUTCOMES.has(value);
}

function validateRemovalRequest(request: NativeEntryRemovalRequest, artifactPath: string): void {
  const fields: readonly [string, unknown][] = [
    ["parent", request.parent],
    ["name", request.name],
    ["authorityRoot", request.authorityRoot],
  ];
  if (
    fields.some(
      ([, value]) => typeof value !== "string" || value.length === 0 || value.includes("\u0000"),
    ) ||
    request.name.includes("/") ||
    [
      request.device,
      request.inode,
      request.links,
      request.parentDevice,
      request.parentInode,
      request.rootDevice,
      request.rootInode,
    ].some((value) => typeof value !== "bigint" || value < 0n)
  ) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the entry removal request has invalid descriptor authority or identity values",
      artifactPath,
    );
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function identity(value: unknown, artifactPath: string): bigint | null {
  if (value === null) return null;
  if (typeof value !== "string" || !/^\d+$/u.test(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned a non-decimal retirement identity",
      artifactPath,
    );
  }
  try {
    return BigInt(value);
  } catch {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the artifact returned an invalid retirement identity",
      artifactPath,
    );
  }
}

function validateRequest(request: NativeRetirementRequest, artifactPath: string): void {
  const fields: readonly [string, unknown][] = [
    ["sourceParent", request.sourceParent],
    ["sourceName", request.sourceName],
    ["stageParent", request.stageParent],
    ["stageName", request.stageName],
    ["authorityRoot", request.authorityRoot],
  ];
  if (
    fields.some(
      ([, value]) => typeof value !== "string" || value.length === 0 || value.includes("\u0000"),
    ) ||
    request.sourceName.includes("/") ||
    request.stageName.includes("/") ||
    [
      request.sourceDevice,
      request.sourceInode,
      request.parentDevice,
      request.parentInode,
      request.stageDevice,
      request.stageInode,
      request.rootDevice,
      request.rootInode,
    ].some((value) => typeof value !== "bigint" || value < 0n)
  ) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the retirement request has invalid descriptor authority or identity values",
      artifactPath,
    );
  }
}

export function loadedNativeRetirement(
  nativeRetireEntry: (...args: readonly unknown[]) => unknown,
  artifactPath: string,
): (request: NativeRetirementRequest) => NativeRetirementResult {
  return (request: NativeRetirementRequest): NativeRetirementResult => {
    validateRequest(request, artifactPath);
    const value: unknown = Reflect.apply(nativeRetireEntry, undefined, [
      {
        ...request,
        sourceDevice: request.sourceDevice.toString(),
        sourceInode: request.sourceInode.toString(),
        parentDevice: request.parentDevice.toString(),
        parentInode: request.parentInode.toString(),
        stageDevice: request.stageDevice.toString(),
        stageInode: request.stageInode.toString(),
        rootDevice: request.rootDevice.toString(),
        rootInode: request.rootInode.toString(),
      },
    ]);
    if (!isRecord(value)) {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "the artifact returned an invalid retirement result",
        artifactPath,
      );
    }
    const outcome = value.outcome;
    if (
      !isRetirementOutcome(outcome) ||
      (value.device !== null && typeof value.device !== "string") ||
      (value.inode !== null && typeof value.inode !== "string")
    ) {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "the artifact returned an invalid retirement result shape",
        artifactPath,
      );
    }
    return Object.freeze({
      outcome,
      device: identity(value.device, artifactPath),
      inode: identity(value.inode, artifactPath),
    });
  };
}

export function loadedNativeEntryRemoval(
  nativeRemoveEntry: (...args: readonly unknown[]) => unknown,
  artifactPath: string,
): (request: NativeEntryRemovalRequest) => NativeRetirementResult {
  return (request: NativeEntryRemovalRequest): NativeRetirementResult => {
    validateRemovalRequest(request, artifactPath);
    const value: unknown = Reflect.apply(nativeRemoveEntry, undefined, [
      {
        ...request,
        device: request.device.toString(),
        inode: request.inode.toString(),
        links: request.links.toString(),
        parentDevice: request.parentDevice.toString(),
        parentInode: request.parentInode.toString(),
        rootDevice: request.rootDevice.toString(),
        rootInode: request.rootInode.toString(),
      },
    ]);
    if (!isRecord(value)) {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "the artifact returned an invalid entry removal result",
        artifactPath,
      );
    }
    const outcome = value.outcome;
    if (
      !isRetirementOutcome(outcome) ||
      (value.device !== null && typeof value.device !== "string") ||
      (value.inode !== null && typeof value.inode !== "string")
    ) {
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_INVALID",
        "the artifact returned an invalid entry removal result shape",
        artifactPath,
      );
    }
    return Object.freeze({
      outcome,
      device: identity(value.device, artifactPath),
      inode: identity(value.inode, artifactPath),
    });
  };
}
