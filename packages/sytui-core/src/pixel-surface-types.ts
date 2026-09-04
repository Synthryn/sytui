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
/** Profiles other than Kitty are intentionally cell/semantic-only. */
export type PixelSurfaceProfile = "kitty" | "graphics" | "cell" | "media" | "stop";
export type PixelSurfaceCapabilityName = "kitty";
export type PixelSurfaceCapabilityState = "supported" | "unsupported" | "unknown";

/** Generation-scoped positive capability evidence supplied by a host. */
export interface PixelSurfaceCapabilityEvidence {
  readonly name?: PixelSurfaceCapabilityName;
  readonly capability?: PixelSurfaceCapabilityName;
  readonly state?: PixelSurfaceCapabilityState;
  readonly supported?: boolean;
  readonly profile: PixelSurfaceProfile;
  readonly sessionGeneration: string;
}

/** Compatibility-friendly capability record for the core/native seam. */
export interface PixelSurfaceCapabilities {
  readonly kitty?: boolean;
  readonly graphics?: boolean;
  readonly capability?: PixelSurfaceCapabilityName;
  readonly state?: PixelSurfaceCapabilityState;
  readonly profile?: PixelSurfaceProfile;
  readonly sessionGeneration?: string;
}

export type PixelSurfaceCapabilityInput =
  | PixelSurfaceCapabilities
  | PixelSurfaceCapabilityEvidence
  | PixelSurfaceCapabilityName;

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

/** Checked input handed to a host-owned Rust custom-raster adapter. */
export interface PixelSurfaceNativeRequest {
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
  readonly profile: PixelSurfaceProfile;
  readonly sessionGeneration: string;
}

/** Native resource handle returned after successful Rust admission. */
export interface PixelSurfaceNativeRaster {
  readonly kind: "raster";
  readonly handle: object;
  readonly resource: PixelSurfaceResourceIdentity;
  readonly format: PixelSurfaceFormat;
  readonly width: number;
  readonly height: number;
  readonly bounds: CustomPaintRect;
  readonly damage: CustomPaintRect;
  readonly sessionGeneration: string;
}

/** Native adapter is the only owner allowed to admit or release pixels. */
export interface PixelSurfaceNativeAdapter {
  readonly admit: (request: PixelSurfaceNativeRequest) => unknown;
  readonly replace: (current: object, request: PixelSurfaceNativeRequest) => unknown;
  readonly cleanup?: (current: object) => unknown;
  readonly release?: (current: object) => unknown;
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
  /** Alias for callers that name the decoded payload as bytes. */
  readonly bytes?: Uint8Array | readonly number[];
  /** Alias for callers that name the decoded payload as data. */
  readonly data?: Uint8Array | readonly number[];
  /** Alias for callers that name the decoded payload as pixels. */
  readonly pixels?: Uint8Array | readonly number[];
  readonly format?: PixelSurfaceFormat;
  readonly bounds?: CustomPaintRect;
  readonly logicalBounds?: CustomPaintRect;
  readonly damage?: CustomPaintRect;
  readonly logicalDamage?: CustomPaintRect;
  readonly semantic?: PixelSurfaceSemanticSource | string;
  readonly semanticText?: string;
  readonly updateRate?: number;
  readonly sourceOrder?: number;
  readonly placementId?: number;
  readonly zIndex?: number;
  readonly frame?: number;
  readonly profile?: PixelSurfaceProfile;
  readonly capability?: PixelSurfaceCapabilityInput;
  readonly capabilities?: PixelSurfaceCapabilityInput;
  readonly fallback?: CustomPaintFallback;
  readonly forceCell?: boolean;
  readonly adapter?: PixelSurfaceNativeAdapter;
  readonly native?: PixelSurfaceNativeAdapter;
}

export interface PixelSurfaceReplacement {
  readonly resource: PixelSurfaceResourceIdentity;
  readonly rgba?: Uint8Array | readonly number[];
  readonly bytes?: Uint8Array | readonly number[];
  readonly data?: Uint8Array | readonly number[];
  readonly pixels?: Uint8Array | readonly number[];
  readonly width?: number;
  readonly height?: number;
  readonly damage?: CustomPaintRect;
  readonly logicalDamage?: CustomPaintRect;
  readonly updateRate?: number;
  readonly frame: number;
  readonly profile?: PixelSurfaceProfile;
  readonly capability?: PixelSurfaceCapabilityInput;
  readonly capabilities?: PixelSurfaceCapabilityInput;
}

export interface PixelSurfaceDisposalReceipt {
  readonly disposed: true;
  readonly cleanupInvoked: boolean;
}

export interface PixelSurface {
  readonly node: CustomPaintNode;
  readonly id: string;
  readonly revision: typeof CURRENT_PIXEL_SURFACE_REVISION;
  readonly format: PixelSurfaceFormat;
  readonly width: number;
  readonly height: number;
  /** Return a defensive copy; native residency stays adapter-owned. */
  readonly rgba: Uint8Array;
  readonly bytes: Uint8Array;
  readonly data: Uint8Array;
  readonly pixels: Uint8Array;
  readonly resource: PixelSurfaceResourceIdentity;
  readonly bounds: CustomPaintRect;
  readonly logicalBounds: CustomPaintRect;
  readonly damage: CustomPaintRect;
  readonly logicalDamage: CustomPaintRect;
  readonly semantic: PixelSurfaceSemanticSource;
  readonly fallback: CustomPaintFallback;
  readonly updateRate: number;
  readonly frame: number;
  readonly forceCell: boolean;
  readonly disposed: boolean;
  readonly admitted: PixelSurfaceAdmission | null;
  readonly request: () => PixelSurfaceNativeRequest;
  readonly fallbackValue: () => PixelSurfaceAdmission;
  readonly admit: (options?: PixelSurfaceAdmissionOptions) => ContractResult<PixelSurfaceAdmission>;
  readonly render: (
    options?: PixelSurfaceAdmissionOptions,
  ) => ContractResult<PixelSurfaceAdmission>;
  readonly replace: (replacement: PixelSurfaceReplacement) => ContractResult<PixelSurfaceAdmission>;
  readonly update: (replacement: PixelSurfaceReplacement) => ContractResult<PixelSurfaceAdmission>;
  readonly dispose: () => ContractResult<PixelSurfaceDisposalReceipt>;
}

export interface PixelSurfaceAdmissionOptions {
  readonly profile?: PixelSurfaceProfile;
  readonly capability?: PixelSurfaceCapabilityInput;
  readonly capabilities?: PixelSurfaceCapabilityInput;
  readonly forceCell?: boolean;
}
