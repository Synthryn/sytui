import { fieldPath } from "./declarative-errors.ts";
import type { JsonObject } from "@sytui/spec";

export interface ParseResult<Value> {
  readonly value: Value | null;
  readonly path: string | undefined;
}

export function parsed<Value>(value: Value): ParseResult<Value> {
  return { value, path: undefined };
}

export function rejected<Value = never>(path: string): ParseResult<Value> {
  return { value: null, path };
}

export function firstMissingPath(
  object: JsonObject,
  keys: readonly string[],
  path: string,
): string {
  for (const key of keys) {
    if (!Object.hasOwn(object, key)) return appendPath(path, key);
  }
  return path;
}

export function appendPath(path: string, segment: string | number): string {
  const suffix = fieldPath(segment);
  return path === "" ? suffix : `${path}${suffix}`;
}

export function firstDefinedPath(paths: readonly (string | undefined)[]): string | undefined {
  for (const path of paths) {
    if (path !== undefined) return path;
  }
  return undefined;
}
