import { contractSuccess, type ContractResult } from "@sytui/spec";

import type { CustomPaintFallback, CustomPaintRect } from "./custom-paint.ts";

import {
  CURRENT_PIXEL_SURFACE_REVISION,
  type PixelSurfaceFormat,
  type PixelSurface,
  type PixelSurfaceAdmission,
  type PixelSurfaceAdmissionOptions,
  type PixelSurfaceDisposalReceipt,
  type PixelSurfaceNativeRequest,
  type PixelSurfaceOptions,
  type PixelSurfaceReplacement,
  type PixelSurfaceResourceIdentity,
  type PixelSurfaceSemanticSource,
} from "./pixel-surface-types.ts";
import {
  admissionKey,
  capture,
  captureReplacement,
  disposedFailure,
  fallbackAdmission,
  nativeRequest,
  normalizeNativeAdmission,
  pixelSurfaceFailure,
  positiveKittyEvidence,
  staleAdmissionFailure,
  type CapturedPixelSurface,
} from "./pixel-surface-validation.ts";

export {
  CURRENT_PIXEL_SURFACE_REVISION,
  MAX_PIXEL_SURFACE_BYTES,
  MAX_PIXEL_SURFACE_DIMENSION,
  MAX_PIXEL_SURFACE_PIXELS,
  MAX_PIXEL_SURFACE_SEMANTIC_BYTES,
  MAX_PIXEL_SURFACE_SOURCE_ORDER,
  MAX_PIXEL_SURFACE_UPDATES_PER_SECOND,
  PIXEL_SURFACE_CONTRACT_ID,
  PIXEL_SURFACE_FORMAT,
  RGBA8_BYTES_PER_PIXEL,
} from "./pixel-surface-types.ts";
export type {
  PixelSurface,
  PixelSurfaceAdmission,
  PixelSurfaceAdmissionOptions,
  PixelSurfaceCapabilities,
  PixelSurfaceCapabilityEvidence,
  PixelSurfaceCapabilityInput,
  PixelSurfaceCapabilityName,
  PixelSurfaceCapabilityState,
  PixelSurfaceDisposalReceipt,
  PixelSurfaceFormat,
  PixelSurfaceNativeAdapter,
  PixelSurfaceNativeAdmission,
  PixelSurfaceNativeRaster,
  PixelSurfaceNativeRequest,
  PixelSurfaceOptions,
  PixelSurfaceProfile,
  PixelSurfaceReplacement,
  PixelSurfaceResourceIdentity,
  PixelSurfaceSemanticSource,
} from "./pixel-surface-types.ts";

const FREEZE = Object.freeze;

/** Create a bounded resource descriptor without touching a terminal backend. */
export function createPixelSurface(options: PixelSurfaceOptions): ContractResult<PixelSurface> {
  try {
    const captured = capture(options);
    return contractSuccess(FREEZE(new RetainedPixelSurface(captured)));
  } catch (cause: unknown) {
    return pixelSurfaceFailure(cause);
  }
}

class RetainedPixelSurface implements PixelSurface {
  #options: CapturedPixelSurface;
  #current: CapturedPixelSurface;
  #admission: PixelSurfaceAdmission | null = null;
  #admissionKey: string | null = null;
  #nativeHandle: object | null = null;
  #disposed = false;
  #cleanupInvoked = false;

  constructor(options: CapturedPixelSurface) {
    this.#options = options;
    this.#current = options;
  }

  get node(): CapturedPixelSurface["node"] {
    return this.#current.node;
  }

  get id(): string {
    return this.#options.id;
  }

  get revision(): typeof CURRENT_PIXEL_SURFACE_REVISION {
    return CURRENT_PIXEL_SURFACE_REVISION;
  }

  get format(): PixelSurfaceFormat {
    return this.#options.format;
  }

  get width(): number {
    return this.#current.width;
  }

  get height(): number {
    return this.#current.height;
  }

  get rgba(): Uint8Array {
    return this.#current.rgba.slice();
  }

  get bytes(): Uint8Array {
    return this.rgba;
  }

  get data(): Uint8Array {
    return this.rgba;
  }

  get pixels(): Uint8Array {
    return this.rgba;
  }

  get resource(): PixelSurfaceResourceIdentity {
    return this.#current.resource;
  }

  get bounds(): CustomPaintRect {
    return this.#current.bounds;
  }

  get logicalBounds(): CustomPaintRect {
    return this.bounds;
  }

  get damage(): CustomPaintRect {
    return this.#current.damage;
  }

  get logicalDamage(): CustomPaintRect {
    return this.damage;
  }

  get semantic(): PixelSurfaceSemanticSource {
    return this.#current.semantic;
  }

  get fallback(): CustomPaintFallback {
    return this.#current.fallback;
  }

  get updateRate(): number {
    return this.#current.updateRate;
  }

  get frame(): number {
    return this.#current.frame;
  }

  get forceCell(): boolean {
    return this.#options.forceCell;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  get admitted(): PixelSurfaceAdmission | null {
    return this.#admission;
  }

  request(): PixelSurfaceNativeRequest {
    return nativeRequest(this.#current, this.#current.resource, this.#current.frame);
  }

  fallbackValue(): PixelSurfaceAdmission {
    return fallbackAdmission(
      this.#current.fallback,
      this.#current.semantic,
      this.#current.forceCell,
    );
  }

  admit(options: PixelSurfaceAdmissionOptions = {}): ContractResult<PixelSurfaceAdmission> {
    try {
      if (this.#disposed) return disposedFailure();
      const profile = options.profile ?? this.#current.profile;
      const capability = options.capability ?? options.capabilities ?? this.#current.capability;
      const forcedCell = options.forceCell ?? this.#current.forceCell;
      const key = admissionKey(profile, capability, forcedCell);
      if (this.#admission !== null && this.#admissionKey === key) {
        return contractSuccess(this.#admission);
      }
      if (this.#admission !== null && this.#nativeHandle !== null) {
        return staleAdmissionFailure();
      }
      if (forcedCell || !positiveKittyEvidence(profile, capability)) {
        const fallback = fallbackAdmission(
          this.#current.fallback,
          this.#current.semantic,
          forcedCell,
        );
        this.#admission = fallback;
        this.#admissionKey = key;
        return contractSuccess(fallback);
      }
      const adapter = this.#current.adapter;
      if (adapter === undefined) {
        const fallback = fallbackAdmission(this.#current.fallback, this.#current.semantic, false);
        this.#admission = fallback;
        this.#admissionKey = key;
        return contractSuccess(fallback);
      }
      const result = normalizeNativeAdmission(
        adapter.admit(
          nativeRequest(
            this.#current,
            this.#current.resource,
            this.#current.frame,
            profile,
            capability,
          ),
        ),
        this.#current,
        capability,
      );
      if (result.kind === "raster") this.#nativeHandle = result.resource.handle;
      this.#admission = result;
      this.#admissionKey = key;
      return contractSuccess(result);
    } catch (cause: unknown) {
      return pixelSurfaceFailure(cause);
    }
  }

  render(options: PixelSurfaceAdmissionOptions = {}): ContractResult<PixelSurfaceAdmission> {
    return this.admit(options);
  }

  replace(replacement: PixelSurfaceReplacement): ContractResult<PixelSurfaceAdmission> {
    if (this.#disposed) return disposedFailure();
    try {
      const next = captureReplacement(this.#current, replacement);
      const profile = replacement.profile ?? this.#current.profile;
      const capability =
        replacement.capability ?? replacement.capabilities ?? this.#current.capability;
      if (!positiveKittyEvidence(profile, capability) || this.#current.forceCell) {
        this.#cleanupNativeHandle();
        this.#current = next;
        this.#admission = fallbackAdmission(
          this.#current.fallback,
          this.#current.semantic,
          this.#current.forceCell,
        );
        this.#admissionKey = admissionKey(profile, capability, this.#current.forceCell);
        return contractSuccess(this.#admission);
      }
      const adapter = this.#current.adapter;
      if (adapter === undefined) {
        this.#cleanupNativeHandle();
        this.#current = next;
        this.#admission = fallbackAdmission(this.#current.fallback, this.#current.semantic, false);
        this.#admissionKey = admissionKey(profile, capability, false);
        return contractSuccess(this.#admission);
      }
      const current = this.#nativeHandle;
      if (current === null) {
        this.#admission = null;
        this.#admissionKey = null;
        const admitted = this.admit({ profile, capabilities: capability });
        if (!admitted.ok || admitted.value.kind !== "raster") return admitted;
      }
      const currentHandle = this.#nativeHandle;
      if (currentHandle === null) throw new TypeError("pixel surface native handle was missing");
      const request = nativeRequest(next, next.resource, next.frame, profile, capability);
      const result = normalizeNativeAdmission(
        adapter.replace(currentHandle, request),
        next,
        capability,
      );
      this.#current = next;
      if (result.kind === "raster") this.#nativeHandle = result.resource.handle;
      else {
        this.#cleanupNativeHandle();
      }
      this.#admission = result;
      this.#admissionKey = admissionKey(profile, capability, false);
      return contractSuccess(result);
    } catch (cause: unknown) {
      return pixelSurfaceFailure(cause);
    }
  }

  update(replacement: PixelSurfaceReplacement): ContractResult<PixelSurfaceAdmission> {
    return this.replace(replacement);
  }

  dispose(): ContractResult<PixelSurfaceDisposalReceipt> {
    if (this.#disposed) {
      return contractSuccess(FREEZE({ cleanupInvoked: this.#cleanupInvoked, disposed: true }));
    }
    try {
      this.#cleanupNativeHandle();
      this.#disposed = true;
      return contractSuccess(FREEZE({ cleanupInvoked: this.#cleanupInvoked, disposed: true }));
    } catch (cause: unknown) {
      return pixelSurfaceFailure(cause);
    }
  }

  #cleanupNativeHandle(): void {
    if (this.#nativeHandle === null) return;
    const adapter = this.#current.adapter;
    if (adapter === undefined || (adapter.cleanup === undefined && adapter.release === undefined))
      throw new TypeError("pixel surface native cleanup adapter was missing");
    if (adapter.cleanup !== undefined) adapter.cleanup(this.#nativeHandle);
    else adapter.release?.(this.#nativeHandle);
    this.#nativeHandle = null;
    this.#cleanupInvoked = true;
  }
}
