import { selectAttestedProvenanceCell } from "./native-artifact-identity.ts";
import type { ProvenanceRecord } from "./native-provenance.ts";

type GlibcFailure = (
  code: "SYTUI_NATIVE_ARTIFACT_INVALID" | "SYTUI_NATIVE_PLATFORM_UNSUPPORTED",
  message: string,
  path: string,
) => Error;

const VERSION_PATTERN = /^\d+(?:\.\d+)+$/u;

function isRecord(value: unknown): value is ProvenanceRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function compareVersions(left: string, right: string): number | null {
  if (!VERSION_PATTERN.test(left) || !VERSION_PATTERN.test(right)) return null;
  const leftParts = left.split(".").map(Number);
  const rightParts = right.split(".").map(Number);
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function runtimeGlibcVersion(): string | null {
  try {
    const report: unknown = process.report?.getReport();
    const header = isRecord(report) ? report.header : null;
    return isRecord(header) && typeof header.glibcVersionRuntime === "string"
      ? header.glibcVersionRuntime
      : null;
  } catch {
    // The diagnostic report is optional (absent on some runtimes); an unknown libc is not an error.
    return null;
  }
}

export function assertGlibcRuntimeSupported(
  cell: ProvenanceRecord,
  provenance: ProvenanceRecord,
  artifactPath: string,
  failure: GlibcFailure,
  runtimeVersionOverride?: string | null,
): void {
  if (cell.libc !== "gnu") return;
  // The process report costs ~10 ms, so only glibc cells pay for it.
  const runtimeVersion =
    runtimeVersionOverride === undefined ? runtimeGlibcVersion() : runtimeVersionOverride;
  const cellId = typeof cell.id === "string" ? cell.id : null;
  const provenanceCell = cellId === null ? null : selectAttestedProvenanceCell(provenance, cellId);
  const glibc = isRecord(provenanceCell?.glibc) ? provenanceCell.glibc : null;
  const baseline = glibc !== null && typeof glibc.baseline === "string" ? glibc.baseline : null;
  const comparison =
    baseline === null || runtimeVersion === null ? null : compareVersions(runtimeVersion, baseline);
  if (comparison === null) {
    throw failure(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "native artifact GLIBC compatibility metadata is invalid",
      artifactPath,
    );
  }
  if (comparison < 0) {
    throw failure(
      "SYTUI_NATIVE_PLATFORM_UNSUPPORTED",
      `host GLIBC_${runtimeVersion} is older than the supported GLIBC_${baseline} baseline; use a host with glibc ${baseline} or newer`,
      artifactPath,
    );
  }
}
