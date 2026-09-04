import type { ContractResult } from "@sytui/spec";

import type {
  CustomPaintCellFallback,
  CustomPaintFallback,
  CustomPaintNode,
  CustomPaintRect,
} from "./custom-paint.ts";

const BYTES_PER_PIXEL = 4;

/** Stable identity for the decoded pixel-surface resource boundary. */
export const PIXEL_SURFACE_CONTRACT_ID = "sytui.pixel-surface" as const;
/** Current major/minor revision consumed by the native resource adapter. */
export const CURRENT_PIXEL_SURFACE_REVISION = "0.1" as const;
/** The only decoded format accepted by the custom-raster Rust contract. */
export const PIXEL_SURFACE_FORMAT = "rgba8" as const;
export const RGBA8_BYTES_PER_PIXEL = BYTES_PER_PIXEL;

/** Keep these bounds in step with the Rust graphics budget hard limits. */
export const MAX_PIXEL_SURFACE_DIMENSION = 32_768;
export const MAX_PIXEL_SURFACE_PIXELS = 16 * 1024 * 1024;
export const MAX_PIXEL_SURFACE_BYTES = MAX_PIXEL_SURFACE_PIXELS * BYTES_PER_PIXEL;
export const MAX_PIXEL_SURFACE_SEMANTIC_BYTES = 16_384;
export const MAX_PIXEL_SURFACE_UPDATES_PER_SECOND = 60;
export const MAX_PIXEL_SURFACE_SOURCE_ORDER = 65_536;

export type PixelSurfaceFormat = typeof PIXEL_SURFACE_FORMAT;
export type PixelSurfaceCapabilityName = "kitty";

/** Exact terminal route and observed geometry that may admit a raster. */
export interface PixelSurfaceCapabilityWitness {
  readonly profile: "kitty";
  readonly state: "supported";
  readonly sessionGeneration: string;
  readonly routeGeneration: string;
  readonly resizeGeneration: string;
  readonly columns: number;
  readonly rows: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly windowWidth: number;
  readonly windowHeight: number;
}

/** Numeric image identity retained by the Rust resource ledger. */
export interface PixelSurfaceResourceIdentity {
  readonly id: number;
  readonly generation: number;
}

/** Semantic text retained independently from decoded pixels. */
export interface PixelSurfaceSemanticSource {
  readonly displayText?: string;
  readonly semanticText: string;
  readonly copyText?: string;
  readonly searchText?: string;
}

/** Checked input handed to a private host-owned Rust custom-raster adapter. */
export interface PixelSurfaceNativeRequest extends PixelSurfaceCapabilityWitness {
  readonly contractId: typeof PIXEL_SURFACE_CONTRACT_ID;
  readonly revision: typeof CURRENT_PIXEL_SURFACE_REVISION;
  readonly id: string;
  readonly resource: PixelSurfaceResourceIdentity;
  readonly format: PixelSurfaceFormat;
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  readonly bounds: CustomPaintRect;
  readonly damage: CustomPaintRect;
  readonly sourceOrder: number;
  readonly placementId: number;
  readonly zIndex: number;
  readonly semantic: PixelSurfaceSemanticSource;
  readonly updateRate: number;
  readonly frame: number;
}

/** Native raster metadata after a host-issued receipt has been admitted. */
export interface PixelSurfaceNativeRaster extends PixelSurfaceCapabilityWitness {
  readonly kind: "raster";
  readonly resource: PixelSurfaceResourceIdentity;
  readonly format: PixelSurfaceFormat;
  readonly width: number;
  readonly height: number;
  readonly bounds: CustomPaintRect;
  readonly damage: CustomPaintRect;
}

export type PixelSurfaceNativeAdmission =
  | PixelSurfaceNativeRaster
  | Readonly<{
      readonly kind: "cell-fallback";
      readonly fallback: CustomPaintCellFallback;
      readonly semantic: PixelSurfaceSemanticSource;
    }>
  | Readonly<{
      readonly kind: "semantic-fallback";
      readonly requiredCapability: PixelSurfaceCapabilityName;
      readonly semantic: PixelSurfaceSemanticSource;
    }>;

export type PixelSurfaceAdmission =
  | Readonly<{
      readonly kind: "raster";
      readonly resource: PixelSurfaceNativeRaster;
    }>
  | Readonly<{
      readonly kind: "cell-fallback";
      readonly fallback: CustomPaintCellFallback;
      readonly semantic: PixelSurfaceSemanticSource;
      readonly forcedCell: boolean;
    }>
  | Readonly<{
      readonly kind: "semantic-fallback";
      readonly requiredCapability: PixelSurfaceCapabilityName;
      readonly semantic: PixelSurfaceSemanticSource;
      readonly forcedCell: boolean;
    }>;

export interface PixelSurfaceOptions {
  readonly node: CustomPaintNode;
  readonly resource: PixelSurfaceResourceIdentity;
  readonly width: number;
  readonly height: number;
  readonly rgba?: Uint8Array | readonly number[];
  readonly bytes?: Uint8Array | readonly number[];
  readonly format?: PixelSurfaceFormat;
  readonly bounds?: CustomPaintRect;
  readonly damage?: CustomPaintRect;
  readonly semantic?: PixelSurfaceSemanticSource | string;
  readonly updateRate?: number;
  readonly sourceOrder?: number;
  readonly placementId?: number;
  readonly zIndex?: number;
  readonly frame?: number;
  readonly fallback?: CustomPaintFallback;
  readonly forceCell?: boolean;
}

export interface PixelSurfaceReplacement {
  readonly resource: PixelSurfaceResourceIdentity;
  readonly rgba?: Uint8Array | readonly number[];
  readonly bytes?: Uint8Array | readonly number[];
  readonly width?: number;
  readonly height?: number;
  readonly damage?: CustomPaintRect;
  readonly updateRate?: number;
  readonly frame: number;
}

export interface PixelSurfaceDisposalReceipt {
  readonly disposed: true;
  readonly cleanupInvoked: boolean;
}

export interface PixelSurfaceAdmissionOptions {
  readonly forceCell?: boolean;
}

export interface PixelSurface {
  readonly node: CustomPaintNode;
  readonly id: string;
  readonly revision: typeof CURRENT_PIXEL_SURFACE_REVISION;
  readonly format: PixelSurfaceFormat;
  readonly width: number;
  readonly height: number;
  /** Return a defensive copy while payload is retained; throws after transfer/disposal. */
  readonly rgba: Uint8Array;
  readonly bytes: Uint8Array;
  readonly resource: PixelSurfaceResourceIdentity;
  readonly bounds: CustomPaintRect;
  readonly damage: CustomPaintRect;
  readonly semantic: PixelSurfaceSemanticSource;
  readonly fallback: CustomPaintFallback;
  readonly updateRate: number;
  readonly frame: number;
  readonly forceCell: boolean;
  readonly disposed: boolean;
  readonly admitted: PixelSurfaceAdmission | null;
  readonly request: () => ContractResult<PixelSurfaceNativeRequest>;
  readonly fallbackValue: () => PixelSurfaceAdmission;
  readonly admit: (options?: PixelSurfaceAdmissionOptions) => ContractResult<PixelSurfaceAdmission>;
  readonly render: (
    options?: PixelSurfaceAdmissionOptions,
  ) => ContractResult<PixelSurfaceAdmission>;
  readonly replace: (replacement: PixelSurfaceReplacement) => ContractResult<PixelSurfaceAdmission>;
  readonly update: (replacement: PixelSurfaceReplacement) => ContractResult<PixelSurfaceAdmission>;
  readonly dispose: () => ContractResult<PixelSurfaceDisposalReceipt>;
}
