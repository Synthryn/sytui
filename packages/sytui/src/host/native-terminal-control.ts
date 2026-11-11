/** Validate a native terminal-control completion: a promise resolving to nothing. */
export function nativeTerminalControlPromise(
  value: unknown,
  operation: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): Promise<void> {
  if (!(value instanceof Promise)) {
    throw invalidArtifact(
      `the artifact returned a non-promise ${operation} completion`,
      artifactPath,
    );
  }
  return value.then((completion: unknown) => {
    if (completion !== undefined) {
      throw invalidArtifact(
        `the artifact returned an invalid ${operation} completion`,
        artifactPath,
      );
    }
    return undefined;
  });
}
