import type { JsonValue, ResourceProfile } from "@sytui/spec";
import type { DeclarativeManifest } from "./declarative-types.ts";
import { MAX_CAPABILITIES, RESOURCE_FIELDS } from "./declarative-limits.ts";
import {
  appendPath,
  firstDefinedPath,
  firstKeyMismatchPath,
  parsed,
  rejected,
  type ParseResult,
} from "./declarative-parse-support.ts";
import {
  asObject,
  boundedArray,
  hasExactKeys,
  isIdentifier,
  isText,
  readIdentifier,
  readNumber,
  readString,
  readText,
} from "./declarative-values.ts";

const RESOURCE_PROFILE_KEYS = Object.freeze(["profileId", "revision", ...RESOURCE_FIELDS] as const);

export function parseStringArrayAt(
  value: JsonValue | undefined,
  maximum: number,
  path: string,
): ParseResult<readonly string[]> {
  const array = boundedArray(value, maximum);
  if (array === null) return rejected(path || "/");
  const output: string[] = [];
  for (let index = 0; index < array.length; index += 1) {
    const entry = array[index];
    if (typeof entry !== "string" || !isText(entry)) {
      return rejected(appendPath(path, index));
    }
    output.push(entry);
  }
  return parsed(Object.freeze(output));
}

export function parseIdentifierArrayAt(
  value: JsonValue | undefined,
  maximum: number,
  path: string,
): ParseResult<readonly string[]> {
  const result = parseStringArrayAt(value, maximum, path);
  if (result.value === null) return result;
  for (let index = 0; index < result.value.length; index += 1) {
    const entry = result.value[index];
    if (entry === undefined || !isIdentifier(entry)) return rejected(appendPath(path, index));
    if (result.value.indexOf(entry) !== index) {
      return rejected(appendPath(path, index));
    }
  }
  return result;
}

export function parseStringRecordAt(
  value: JsonValue | undefined,
  maximum: number,
  path: string,
): ParseResult<Readonly<Record<string, string>>> {
  const object = asObject(value);
  if (object === null || Object.keys(object).length > maximum) return rejected(path || "/");
  const output: Record<string, string> = {};
  for (const [key, child] of Object.entries(object)) {
    if (!isIdentifier(key)) return rejected(appendPath(path, key));
    if (typeof child !== "string" || !isText(child)) return rejected(appendPath(path, key));
    output[key] = child;
  }
  return parsed(Object.freeze(output));
}

export function parseCapabilitiesAt(
  value: JsonValue | undefined,
  path: string,
): ParseResult<DeclarativeManifest["capabilityRequests"]> {
  const array = boundedArray(value, MAX_CAPABILITIES);
  if (array === null) return rejected(path || "/");
  const output: DeclarativeManifest["capabilityRequests"][number][] = [];
  for (let index = 0; index < array.length; index += 1) {
    const entry = array[index];
    const entryPath = appendPath(path, index);
    const object = asObject(entry);
    if (object === null || !hasExactKeys(object, ["capability", "required", "scope"]))
      return rejected(
        object === null
          ? entryPath
          : firstKeyMismatchPath(object, ["capability", "required", "scope"], entryPath),
      );
    const capability = readIdentifier(object, "capability");
    const required = object["required"];
    const scope = readIdentifier(object, "scope");
    if (
      capability === null ||
      typeof required !== "boolean" ||
      scope === null ||
      !isDeclarativeCapabilityRequestScope(scope) ||
      output.some((item) => item.capability === capability && item.scope === scope)
    )
      return rejected(
        firstDefinedPath([
          capability === null ? appendPath(entryPath, "capability") : undefined,
          typeof required !== "boolean" ? appendPath(entryPath, "required") : undefined,
          scope === null || !isDeclarativeCapabilityRequestScope(scope)
            ? appendPath(entryPath, "scope")
            : undefined,
          output.some((item) => item.capability === capability && item.scope === scope)
            ? entryPath
            : undefined,
        ]) ?? entryPath,
      );
    output.push(Object.freeze({ capability, required, scope }));
  }
  return parsed(Object.freeze(output));
}

function isDeclarativeCapabilityRequestScope(
  value: string,
): value is DeclarativeManifest["capabilityRequests"][number]["scope"] {
  return value === "global" || value === "hover" || value === "input" || value === "output";
}

export function parseResourceProfileAt(
  value: JsonValue | undefined,
  path: string,
): ParseResult<ResourceProfile> {
  const object = asObject(value);
  if (object === null) return rejected(path || "/");
  if (!hasExactKeys(object, RESOURCE_PROFILE_KEYS)) {
    return rejected(firstKeyMismatchPath(object, RESOURCE_PROFILE_KEYS, path));
  }
  const profileId = readString(object, "profileId");
  const revision = readString(object, "revision");
  if (profileId === null || revision !== "0.1")
    return rejected(
      profileId === null ? appendPath(path, "profileId") : appendPath(path, "revision"),
    );
  const values: Partial<Record<keyof ResourceProfile, number>> = {};
  for (const field of RESOURCE_FIELDS) {
    const numberValue = readNumber(object, field);
    if (
      numberValue === null ||
      !Number.isSafeInteger(numberValue) ||
      numberValue < minimumResourceValue(field)
    ) {
      return rejected(appendPath(path, field));
    }
    values[field] = numberValue;
  }
  if (
    values.memoryBytes === undefined ||
    values.stackBytes === undefined ||
    values.executionMicros === undefined ||
    values.hostCallMicros === undefined ||
    values.messageBytes === undefined ||
    values.sceneNodes === undefined ||
    values.sceneDepth === undefined ||
    values.pendingTasks === undefined ||
    values.eventsPerSecond === undefined ||
    values.outputBytes === undefined ||
    values.terminalOperations === undefined ||
    values.writeBoundaries === undefined ||
    values.persistentStateBytes === undefined ||
    values.restartsPerMinute === undefined
  )
    return rejected(firstKeyMismatchPath(object, RESOURCE_FIELDS, path));
  return parsed(
    Object.freeze({
      profileId,
      revision,
      memoryBytes: values.memoryBytes,
      stackBytes: values.stackBytes,
      executionMicros: values.executionMicros,
      hostCallMicros: values.hostCallMicros,
      messageBytes: values.messageBytes,
      sceneNodes: values.sceneNodes,
      sceneDepth: values.sceneDepth,
      pendingTasks: values.pendingTasks,
      eventsPerSecond: values.eventsPerSecond,
      outputBytes: values.outputBytes,
      terminalOperations: values.terminalOperations,
      writeBoundaries: values.writeBoundaries,
      persistentStateBytes: values.persistentStateBytes,
      restartsPerMinute: values.restartsPerMinute,
    }),
  );
}

function minimumResourceValue(field: (typeof RESOURCE_FIELDS)[number]): number {
  return field === "pendingTasks" ||
    field === "terminalOperations" ||
    field === "writeBoundaries" ||
    field === "persistentStateBytes" ||
    field === "restartsPerMinute"
    ? 0
    : 1;
}

export function parsePublisherAt(
  value: JsonValue | undefined,
  path: string,
): ParseResult<DeclarativeManifest["publisher"]> {
  const object = asObject(value);
  if (object === null) return rejected(path || "/");
  if (!hasExactKeys(object, ["name", "source"])) {
    return rejected(firstKeyMismatchPath(object, ["name", "source"], path));
  }
  const name = readText(object, "name");
  const source = readText(object, "source");
  if (
    name === null ||
    name.length === 0 ||
    name.length > 256 ||
    source === null ||
    source.length === 0 ||
    source.length > 2048 ||
    !source.startsWith("https://")
  ) {
    return rejected(
      name === null || name.length === 0 || name.length > 256
        ? appendPath(path, "name")
        : source === null ||
            source.length === 0 ||
            source.length > 2048 ||
            !source.startsWith("https://")
          ? appendPath(path, "source")
          : path,
    );
  }
  return parsed(Object.freeze({ name, source }));
}
