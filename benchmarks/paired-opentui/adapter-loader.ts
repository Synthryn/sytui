import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { validatePairedAdapter } from "./provenance.ts";
import type { PairedBenchmarkAdapter, PairedEngine } from "./types.ts";

type UnknownRecord = Readonly<Record<string, unknown>>;
type AdapterFactory = () => unknown;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null;
}

function isAdapterFactory(value: unknown): value is AdapterFactory {
  return typeof value === "function";
}

function moduleExport(namespace: UnknownRecord): unknown {
  const candidate = namespace.default ?? namespace.adapter ?? namespace.pairedAdapter;
  if (candidate !== undefined) return candidate;
  const factory = namespace.createPairedAdapter;
  if (isAdapterFactory(factory)) return factory();
  return undefined;
}

function resolveModulePath(modulePath: string, cwd: string): string {
  const candidate = isAbsolute(modulePath) ? modulePath : resolve(cwd, modulePath);
  const resolved = realpathSync(candidate);
  if (!statSync(resolved).isFile()) throw new Error("adapter module must be a regular file");
  return resolved;
}

/** Load a caller-owned adapter; this module never installs or vendors a peer. */
export async function loadPairedAdapter(
  modulePath: string,
  expectedEngine: PairedEngine,
  cwd = process.cwd(),
): Promise<PairedBenchmarkAdapter> {
  if (modulePath.length === 0) throw new Error("adapter module path must not be empty");
  const resolved = resolveModulePath(modulePath, cwd);
  const namespace: unknown = await import(pathToFileURL(resolved).href);
  if (!isRecord(namespace)) throw new Error("adapter module did not return an object");
  const candidate = moduleExport(namespace);
  const adapter = validatePairedAdapter(candidate);
  if (adapter.manifest.engine !== expectedEngine) {
    throw new Error(
      `adapter ${adapter.manifest.adapterId} declares ${adapter.manifest.engine}, expected ${expectedEngine}`,
    );
  }
  return adapter;
}
