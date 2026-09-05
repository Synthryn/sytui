type JsonRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function versionParts(value: unknown): readonly number[] | null {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)+$/u.test(value)) return null;
  const parts = value.split(".").map(Number);
  return parts.every((part) => Number.isSafeInteger(part) && part >= 0) ? parts : null;
}

function compareVersions(left: readonly number[], right: readonly number[]): number {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function validProvenanceGlibc(
  value: unknown,
  target: unknown,
  configurations: Readonly<Record<string, unknown>>,
  fields: readonly string[],
): boolean {
  const configured = typeof target === "string" ? configurations[target] : undefined;
  if (configured === undefined) return value === null;
  if (!isRecord(configured)) return false;
  const configuration = configured;
  const producer = isRecord(configuration.producer) ? configuration.producer : null;
  const baseline = isRecord(value) ? versionParts(value.baseline) : null;
  const maximumRequired = isRecord(value) ? versionParts(value.maximumRequired) : null;
  return (
    isRecord(value) &&
    JSON.stringify(Object.keys(value).toSorted()) === JSON.stringify([...fields].toSorted()) &&
    value.family === "glibc" &&
    producer !== null &&
    value.baseline === producer.glibcBaseline &&
    baseline !== null &&
    maximumRequired !== null &&
    compareVersions(maximumRequired, baseline) <= 0
  );
}

export function validProvenanceToolchain(value: unknown, fields: readonly string[]): boolean {
  return (
    isRecord(value) &&
    JSON.stringify(Object.keys(value).toSorted()) === JSON.stringify([...fields].toSorted()) &&
    (value.rustc === null || (typeof value.rustc === "string" && value.rustc.length > 0))
  );
}

export function validProvenanceLoad(value: unknown, fields: readonly string[]): boolean {
  return (
    isRecord(value) &&
    JSON.stringify(Object.keys(value).toSorted()) === JSON.stringify([...fields].toSorted()) &&
    typeof value.performed === "boolean" &&
    typeof value.reason === "string" &&
    value.reason.length > 0
  );
}

export function validProvenanceSymbol(
  value: unknown,
  fields: readonly string[],
  nativeSymbol: string,
): boolean {
  return (
    isRecord(value) &&
    JSON.stringify(Object.keys(value).toSorted()) === JSON.stringify([...fields].toSorted()) &&
    value.symbol === nativeSymbol &&
    typeof value.tool === "string" &&
    value.tool.length > 0
  );
}

export function validProvenanceInstall(
  value: unknown,
  fields: readonly string[],
  policy: JsonRecord,
): boolean {
  return (
    isRecord(value) &&
    JSON.stringify(Object.keys(value).toSorted()) === JSON.stringify([...fields].toSorted()) &&
    value.downloads === policy.downloads &&
    value.fallback === policy.fallback &&
    value.mode === policy.mode
  );
}

export function validProvenanceArtifact(
  value: unknown,
  fields: readonly string[],
  validDigest: (value: unknown) => value is string,
): value is JsonRecord {
  return (
    isRecord(value) &&
    JSON.stringify(Object.keys(value).toSorted()) === JSON.stringify([...fields].toSorted()) &&
    typeof value.path === "string" &&
    value.path.length > 0 &&
    validDigest(value.sha256) &&
    typeof value.bytes === "number" &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes > 0
  );
}

export function validProvenanceReproducibility(
  value: unknown,
  fields: readonly string[],
  rebuildFields: readonly string[],
  validDigest: (value: unknown) => value is string,
): boolean {
  if (
    !isRecord(value) ||
    JSON.stringify(Object.keys(value).toSorted()) !== JSON.stringify([...fields].toSorted()) ||
    typeof value.sourceDateEpoch !== "string" ||
    value.sourceDateEpoch.length === 0 ||
    value.incremental !== false ||
    value.pathRemapPrefix !== "/sytui" ||
    !isRecord(value.rebuild) ||
    JSON.stringify(Object.keys(value.rebuild).toSorted()) !==
      JSON.stringify([...rebuildFields].toSorted()) ||
    typeof value.rebuild.checked !== "boolean"
  ) {
    return false;
  }
  return value.rebuild.checked ? validDigest(value.rebuild.sha256) : value.rebuild.sha256 === null;
}
