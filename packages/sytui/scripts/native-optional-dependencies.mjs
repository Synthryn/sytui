// Source manifests carry no platform `optionalDependencies`: the `@synthryn/sytui-<cell>` packages are
// private and unpublished, so listing them breaks `pnpm install --frozen-lockfile`. They are injected at pack/stage time.

export const NATIVE_DEPENDENT_PACKAGES = Object.freeze(["@synthryn/sytui"]);

/** Returns `manifest` with every native platform package pinned to `version`. */
export function withNativeOptionalDependencies(manifest, nativeNames, version) {
  if (!NATIVE_DEPENDENT_PACKAGES.includes(manifest.name)) return manifest;
  return {
    ...manifest,
    optionalDependencies: {
      ...manifest.optionalDependencies,
      ...Object.fromEntries(nativeNames.toSorted().map((name) => [name, version])),
    },
  };
}
