function isFunction(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === "function";
}

export function nativeOptionalAppliedCommit<T>(
  value: unknown,
  session: object,
  artifactPath: string,
  parse: (value: unknown, artifactPath: string) => T,
): Readonly<{ readonly lastAppliedCommit: () => T }> | Record<string, never> {
  if (!isFunction(value)) return {};
  return {
    lastAppliedCommit(): T {
      return parse(value.call(session), artifactPath);
    },
  };
}
