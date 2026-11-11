export function nativeBindingCacheKey(
  requestedArtifactPath: string | null | undefined,
  selection: Readonly<{
    readonly platform: string;
    readonly arch: string;
    readonly libc?: string;
    readonly runtime: string;
    readonly runtimeVersion: string;
  }>,
): string | null {
  if (requestedArtifactPath === undefined) return null;
  return JSON.stringify([
    requestedArtifactPath,
    selection.platform,
    selection.arch,
    selection.libc ?? null,
    selection.runtime,
    selection.runtimeVersion,
  ]);
}
