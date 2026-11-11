import { mapGet, mapSet, nativeMap } from "./native-map.ts";

const loadedNativeArtifacts = nativeMap<string, unknown>();

export function loadVerifiedNativeArtifact(cacheKey: string, artifactPath: string): unknown {
  const cached = mapGet(loadedNativeArtifacts, cacheKey);
  if (cached !== undefined) return cached;

  const module: { exports: unknown } = { exports: {} };
  process.dlopen(module, artifactPath);
  mapSet(loadedNativeArtifacts, cacheKey, module.exports);
  return module.exports;
}
