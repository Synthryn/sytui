export {
  activePixelSurfaceReceipt,
  bindPixelSurfaceNativeSession,
  commitPixelSurfaceCleanup,
  commitPixelSurfaceNativeReceipt,
  commitPixelSurfaceReplacement,
  discardPixelSurfaceNativeReceipt,
  issuePixelSurfaceCleanupReceipt,
  issuePixelSurfaceNativeReceipt,
  pixelSurfaceNativeBinding,
  registerPixelSurface,
  registerPixelSurfaceNativeSession,
  takeActivePixelSurfaceReceipt,
  takePixelSurfaceNativeReceipt,
} from "./pixel-surface-authority.ts";
export type {
  PixelSurfaceNativeCapability,
  PixelSurfaceNativeReceiptRecord,
  PixelSurfaceNativeSessionAdapter,
  PixelSurfaceNativeSessionBinding,
} from "./pixel-surface-authority.ts";
