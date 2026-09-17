import {
  isUnicodeProfileId,
  unicodeProfileGraphemeWidths,
  type CustomSurfaceRenderDescriptor,
  type CustomSurfaceRenderedCell,
  type CustomSurfaceRenderedRun,
  type CustomSurfaceResolvedStyle,
  type CustomSurfaceSnapshot,
  type UnicodeProfileId,
} from "@sytui/core";
import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  SYTUI_CORE_REVISION,
  type ContractResult,
} from "@sytui/spec";

/** Public test seam for admitting a descriptor without reaching into native bindings. */
export function createCellSurfaceNativeAdmission(): (
  descriptor: CustomSurfaceRenderDescriptor,
) => ContractResult<CustomSurfaceSnapshot> {
  return admitCellSurfaceDescriptor;
}

/** Admit one checked CellSurface descriptor as deterministic test-native output. */
export function admitCellSurfaceDescriptor(
  descriptor: CustomSurfaceRenderDescriptor,
): ContractResult<CustomSurfaceSnapshot> {
  const profile = descriptor.context.profile;
  if (!isUnicodeProfileId(profile)) {
    return admissionFailure("a supported Unicode profile", String(profile));
  }
  try {
    const cells = descriptor.content.cells.map((entry) => renderedCell(entry, profile));
    const runs = descriptor.content.runs.map((entry) => renderedRun(entry, profile));
    const entries = [...cells, ...runs].toSorted(rowMajor);
    const accessibleText =
      entries.length === 0
        ? descriptor.context.fallbackText
        : entries.map((entry) => entry.text).join("");
    const nativeEvidence = Object.freeze({
      columns: descriptor.context.viewport.columns,
      frameHash: "0",
      profile,
      rows: descriptor.context.viewport.rows,
      spans: Object.freeze(
        entries.map(({ column, row, text, width }) => Object.freeze({ column, row, text, width })),
      ),
    });
    return contractSuccess(
      Object.freeze({
        accessibleText,
        alt: descriptor.alt,
        cells: Object.freeze(cells),
        clipped: false,
        clip: descriptor.context.clip,
        columns: descriptor.context.viewport.columns,
        fallbackReason: null,
        kind: "custom-surface" as const,
        malformedTextClusters: 0,
        nativeEvidence,
        origin: descriptor.context.origin,
        profile,
        protocol: descriptor.protocol,
        rows: descriptor.context.viewport.rows,
        runs: Object.freeze(runs),
        status: "rendered" as const,
      }),
    );
  } catch (cause: unknown) {
    return admissionFailure("a bounded CellSurface descriptor", causeCode(cause));
  }
}

function renderedCell(
  entry: CustomSurfaceRenderDescriptor["content"]["cells"][number],
  profile: UnicodeProfileId,
): CustomSurfaceRenderedCell {
  return {
    ...renderedEntry(entry, profile),
    width: measuredWidth(entry.text, profile),
  };
}

function renderedRun(
  entry: CustomSurfaceRenderDescriptor["content"]["runs"][number],
  profile: UnicodeProfileId,
): CustomSurfaceRenderedRun {
  return {
    ...renderedEntry(entry, profile),
    width: measuredWidth(entry.text, profile),
  };
}

function renderedEntry(
  entry:
    | CustomSurfaceRenderDescriptor["content"]["cells"][number]
    | CustomSurfaceRenderDescriptor["content"]["runs"][number],
  profile: UnicodeProfileId,
): {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly style: CustomSurfaceResolvedStyle;
  readonly semanticOwner: string;
  readonly hitOwner: string | null;
} {
  if (
    !Number.isSafeInteger(entry.column) ||
    entry.column < 0 ||
    !Number.isSafeInteger(entry.row) ||
    entry.row < 0 ||
    entry.text.length === 0
  ) {
    throw new TypeError("CellSurface descriptor entry coordinates or text are invalid");
  }
  measuredWidth(entry.text, profile);
  return {
    column: entry.column,
    row: entry.row,
    text: entry.text,
    style: resolvedStyle(entry.style),
    semanticOwner: entry.semanticOwner ?? entry.hitOwner ?? "custom-surface",
    hitOwner: entry.hitOwner ?? null,
  };
}

function resolvedStyle(
  style: CustomSurfaceRenderDescriptor["content"]["cells"][number]["style"],
): CustomSurfaceResolvedStyle {
  return {
    attributes: Object.freeze([...(style?.attributes ?? [])]),
    background: style?.background ?? "default",
    foreground: style?.foreground ?? "default",
  };
}

function measuredWidth(value: string, profile: UnicodeProfileId): number {
  const widths = unicodeProfileGraphemeWidths(value, profile);
  const width = widths.reduce((total, current) => total + Math.max(0, current), 0);
  if (width < 1) throw new RangeError("CellSurface descriptor text has no visible width");
  return width;
}

function rowMajor(
  left: { readonly row: number; readonly column: number },
  right: { readonly row: number; readonly column: number },
): number {
  return left.row - right.row || left.column - right.column;
}

function admissionFailure(expected: string, received: string): ContractResult<never> {
  return contractFailure({
    class: "invalid-input",
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
    expected: [expected],
    operation: "boundary.parse",
    received: [received],
    remedy: "repair the CellSurface descriptor and retry",
  });
}

function causeCode(cause: unknown): string {
  return cause instanceof Error ? `<${cause.name}>` : "<unknown>";
}
