import { types as nodeTypes } from "node:util";

import { validateContractValue, type RouteEvidence, type RouteHop } from "../spec/index.ts";

import type { ConptyBuildConfiguration, PlatformAdapterError } from "./platform-adapter.ts";
import { hasExactOwnDataProperties, isNonProxyRecord } from "./host-node-validation-primitives.ts";
import { isCanonicalUint64 } from "../runtime/guards.ts";

const MAX_TEXT_LENGTH = 128;
const MAX_IDENTIFIER_LENGTH = 64;
const MAX_BUILD_PART = 65_535;
const MAX_ROUTE_HOPS = 32;
const MINIMUM_CONPTY_BUILD = 17_763;
const PLATFORM_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+:-]*$/u;
const VERSION_PATTERN = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u;

export function parseRouteEvidence(
  value: unknown,
  failure: () => PlatformAdapterError,
): RouteEvidence | PlatformAdapterError {
  if (
    !isNonProxyRecord(value) ||
    !hasExactOwnDataProperties(value, ["observedAt", "routeGeneration", "routeId", "topology"]) ||
    !isBoundedText(value.routeId) ||
    !isCanonicalUint64(value.routeGeneration)
  ) {
    return failure();
  }
  const topologyValues = readClosedArray(value.topology, MAX_ROUTE_HOPS);
  if (!isCanonicalUint64(value.observedAt) || topologyValues === null) {
    return failure();
  }
  const topology: RouteHop[] = [];
  for (const hop of topologyValues) {
    const parsed = parseRouteHop(hop, failure);
    if (parsed instanceof Error) return parsed;
    topology.push(parsed);
  }
  const parsed = Object.freeze({
    routeId: value.routeId,
    routeGeneration: value.routeGeneration,
    observedAt: value.observedAt,
    topology: Object.freeze(topology),
  });
  const validation = validateContractValue("RouteEvidence", parsed);
  return validation.ok ? parsed : failure();
}

function parseRouteHop(
  value: unknown,
  failure: () => PlatformAdapterError,
): RouteHop | PlatformAdapterError {
  if (
    !isNonProxyRecord(value) ||
    !hasExactOwnDataProperties(value, ["configurationHash", "kind", "name", "version"]) ||
    !isBoundedText(value.name)
  ) {
    return failure();
  }
  if (
    value.kind !== "conpty" &&
    value.kind !== "screen" &&
    value.kind !== "ssh" &&
    value.kind !== "terminal" &&
    value.kind !== "tmux" &&
    value.kind !== "zellij"
  ) {
    return failure();
  }
  if (value.version !== null && !isBoundedText(value.version)) {
    return failure();
  }
  if (value.configurationHash !== null && !isSha256(value.configurationHash)) {
    return failure();
  }
  return Object.freeze({
    kind: value.kind,
    name: value.name,
    version: value.version,
    configurationHash: value.configurationHash,
  });
}

export function isSupportedConptyBuild(value: unknown): value is ConptyBuildConfiguration {
  if (
    !isNonProxyRecord(value) ||
    !hasExactOwnDataProperties(value, ["build", "major", "minor"]) ||
    !isBuildPart(value.major) ||
    !isBuildPart(value.minor) ||
    !isBuildPart(value.build)
  ) {
    return false;
  }
  return (
    value.major > 10 ||
    (value.major === 10 && (value.minor > 0 || value.build >= MINIMUM_CONPTY_BUILD))
  );
}

function readClosedArray(value: unknown, maximumLength: number): readonly unknown[] | null {
  if (nodeTypes.isProxy(value) || !Array.isArray(value)) return null;
  try {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Array.prototype) return null;
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    const rawLength: unknown = lengthDescriptor?.value;
    if (
      lengthDescriptor === undefined ||
      !("value" in lengthDescriptor) ||
      typeof rawLength !== "number" ||
      !Number.isSafeInteger(rawLength) ||
      rawLength < 0 ||
      rawLength > maximumLength
    ) {
      return null;
    }
    const keys = Reflect.ownKeys(value);
    if (keys.length !== rawLength + 1) return null;
    const entries: unknown[] = [];
    for (let index = 0; index < rawLength; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, `${index}`);
      if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
        return null;
      }
      entries.push(descriptor.value);
    }
    return Object.freeze(entries);
  } catch {
    // A throwing accessor means the entries are unreadable.
    return null;
  }
}

function isBoundedText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_TEXT_LENGTH &&
    !hasControlCharacter(value)
  );
}

export function isPlatformIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_IDENTIFIER_LENGTH &&
    PLATFORM_IDENTIFIER_PATTERN.test(value)
  );
}

export function isAdapterVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_IDENTIFIER_LENGTH &&
    VERSION_PATTERN.test(value)
  );
}

export function isBuildPart(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_BUILD_PART
  );
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return true;
  }
  return false;
}
