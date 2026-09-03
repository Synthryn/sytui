import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  contractSuccess,
  validateContractValue,
  type CellFrame,
  type ContractResult,
} from "@sytui/spec";

import {
  createCustomSurface,
  type CustomSurface,
  type CustomSurfaceContent,
  type CustomSurfaceLimits,
  type CustomSurfaceRenderOptions,
} from "./custom-surface.ts";

/** The canonical frame accepted by the native cell renderer. */
export type CellSurfaceFrame = CellFrame;

/** Bounds carried by a CellFrame, in terminal cells. */
export type CellSurfaceBounds = Readonly<Pick<CellFrame, "columns" | "rows">>;

/** Cursor metadata carried by a CellFrame. */
export type CellSurfaceCursor = NonNullable<CellFrame["cursor"]>;

export interface CellSurfaceOptions {
  readonly protocol: string;
  readonly alt: string;
  readonly frame: CellSurfaceFrame;
  readonly limits?: CustomSurfaceLimits;
  readonly onDispose?: () => void;
}

/**
 * A frame-backed cell surface. Rendering, Unicode measurement, clipping, and
 * visual continuation cells remain owned by the existing custom-surface
 * native admission path.
 */
export interface CellSurface extends CustomSurface<null> {
  readonly frame: CellSurfaceFrame;
  readonly bounds: CellSurfaceBounds;
  readonly cursor: CellSurfaceFrame["cursor"];
  /** Replace the complete frame as one semantic update. */
  replace(frame: CellSurfaceFrame): ContractResult<CellSurfaceFrame>;
}

/** Create a public CellSurface over the existing checked custom-surface path. */
export function createCellSurface(options: CellSurfaceOptions): ContractResult<CellSurface> {
  try {
    const frame = validateFrame(options.frame);
    if (!frame.ok) return frame;

    let currentFrame = frame.value;
    const custom = createCustomSurface<null>({
      alt: options.alt,
      limits: options.limits,
      onDispose: options.onDispose,
      protocol: options.protocol,
      render: (_slot: null, _context): CustomSurfaceContent => frameContent(currentFrame),
    });
    if (!custom.ok) return custom;

    const surface: CellSurface = Object.freeze({
      get bounds(): CellSurfaceBounds {
        return { columns: currentFrame.columns, rows: currentFrame.rows };
      },
      get cursor(): CellSurfaceFrame["cursor"] {
        return currentFrame.cursor;
      },
      get disposed(): boolean {
        return custom.value.disposed;
      },
      dispose: () => custom.value.dispose(),
      fallback: (renderOptions: CustomSurfaceRenderOptions) => custom.value.fallback(renderOptions),
      fallbackText: custom.value.fallbackText,
      get frame(): CellSurfaceFrame {
        return currentFrame;
      },
      protocol: custom.value.protocol,
      render: (slot: null, renderOptions: CustomSurfaceRenderOptions) =>
        custom.value.render(slot, renderOptions),
      replace: (nextFrame: CellSurfaceFrame): ContractResult<CellSurfaceFrame> => {
        if (custom.value.disposed) return disposedReplacementFailure();
        try {
          const next = validateFrame(nextFrame);
          if (!next.ok) return next;
          currentFrame = next.value;
          return contractSuccess(currentFrame);
        } catch (cause: unknown) {
          return cellSurfaceFailure(cause);
        }
      },
    });
    return contractSuccess(surface);
  } catch (cause: unknown) {
    return cellSurfaceFailure(cause);
  }
}

function validateFrame(value: CellSurfaceFrame): ContractResult<CellSurfaceFrame> {
  const result = validateContractValue("CellFrame", value);
  if (!result.ok) return Object.freeze({ ok: false, error: result.error });
  return contractSuccess(freezeFrame(structuredClone(value)));
}

function freezeFrame(frame: CellSurfaceFrame): CellSurfaceFrame {
  Object.freeze(frame.spec);
  for (const style of frame.styles) {
    Object.freeze(style.attributes);
    Object.freeze(style);
  }
  Object.freeze(frame.styles);
  for (const link of frame.links) Object.freeze(link);
  Object.freeze(frame.links);
  for (const span of frame.spans) Object.freeze(span);
  Object.freeze(frame.spans);
  for (const cell of frame.cells) Object.freeze(cell);
  Object.freeze(frame.cells);
  if (frame.cursor !== null) Object.freeze(frame.cursor);
  return Object.freeze(frame);
}

function frameContent(frame: CellSurfaceFrame): CustomSurfaceContent {
  const styles = new Map(frame.styles.map((style) => [style.id, style] as const));
  return {
    runs: frame.spans.map((span) => {
      const style = styles.get(span.styleId);
      return {
        column: span.startColumn,
        hitOwner: span.hitOwner,
        row: span.row,
        semanticOwner: span.semanticOwner,
        ...(style === undefined
          ? {}
          : {
              style: {
                attributes: style.attributes,
                background: style.background,
                foreground: style.foreground,
              },
            }),
        text: span.text,
      };
    }),
  };
}

function disposedReplacementFailure(): ContractResult<never> {
  return contractFailure({
    class: "invalid-input",
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
    expected: ["an active CellSurface"],
    operation: "boundary.parse",
    received: ["disposed CellSurface"],
    remedy: "create a new CellSurface and retry",
  });
}

function cellSurfaceFailure(cause: unknown): ContractResult<never> {
  return contractFailure({
    class: "invalid-input",
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
    expected: ["a valid CellSurface options record"],
    operation: "boundary.parse",
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the CellSurface options and retry",
  });
}
