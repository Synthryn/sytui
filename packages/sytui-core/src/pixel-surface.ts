import { contractSuccess, type ContractResult } from "@sytui/spec";

import type { CustomPaintFallback, CustomPaintRect } from "./custom-paint.ts";
import {
  commitPixelSurfaceCleanup,
  commitPixelSurfaceNativeReceipt,
  commitPixelSurfaceReplacement,
  currentPixelSurfaceNativeCapability,
  discardPixelSurfaceNativeReceipt,
  pixelSurfaceNativeBinding,
  releasePixelSurfaceNativeReceiptOutput,
  registerPixelSurface,
  reservePixelSurfaceNativeAdmission,
  reservePixelSurfaceNativeReplacement,
  takePixelSurfaceNativeReceipt,
  type PixelSurfaceNativeSessionBinding,
  type PixelSurfaceNativeReceiptRecord,
} from "./pixel-surface-authority.ts";
import {
  CURRENT_PIXEL_SURFACE_REVISION,
  type PixelSurface,
  type PixelSurfaceAdmission,
  type PixelSurfaceAdmissionOptions,
  type PixelSurfaceDisposalReceipt,
  type PixelSurfaceNativeRequest,
  type PixelSurfaceOptions,
  type PixelSurfaceReplacement,
  type PixelSurfaceResourceIdentity,
  type PixelSurfaceSemanticSource,
  type PixelSurfaceFormat,
} from "./pixel-surface-types.ts";
import {
  capture,
  captureReplacement,
  disposedFailure,
  fallbackAdmission,
  nativeRequest,
  normalizeNativeAdmission,
  pixelSurfaceFailure,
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
  PixelSurfaceCapabilityName,
  PixelSurfaceDisposalReceipt,
  PixelSurfaceFormat,
  PixelSurfaceNativeAdmission,
  PixelSurfaceNativeRaster,
  PixelSurfaceNativeRequest,
  PixelSurfaceOptions,
  PixelSurfaceReplacement,
  PixelSurfaceResourceIdentity,
  PixelSurfaceSemanticSource,
} from "./pixel-surface-types.ts";

const FREEZE = Object.freeze;

/** Create a bounded resource descriptor without touching a terminal backend. */
export function createPixelSurface(options: PixelSurfaceOptions): ContractResult<PixelSurface> {
  try {
    const captured = capture(options);
    const surface = FREEZE(new RetainedPixelSurface(captured));
    registerPixelSurface(surface);
    return contractSuccess(surface);
  } catch (cause: unknown) {
    return pixelSurfaceFailure(cause);
  }
}

class RetainedPixelSurface implements PixelSurface {
  readonly #options: CapturedPixelSurface;
  #current: CapturedPixelSurface;
  #payload: Uint8Array | null;
  #admission: PixelSurfaceAdmission | null = null;
  #nativeReceipt: object | null = null;
  #pendingRollback: PendingPixelSurfaceRollback | null = null;
  #cleanupPending = false;
  #disposed = false;
  #cleanupInvoked = false;

  constructor(options: CapturedPixelSurface) {
    this.#options = FREEZE({ ...options, rgba: null });
    this.#current = this.#options;
    this.#payload = options.rgba;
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
    if (this.#disposed || this.#payload === null) {
      throw new TypeError("pixel surface bytes are no longer retained");
    }
    return this.#payload.slice();
  }

  get bytes(): Uint8Array {
    return this.rgba;
  }

  get resource(): PixelSurfaceResourceIdentity {
    return this.#current.resource;
  }

  get bounds(): CustomPaintRect {
    return this.#current.bounds;
  }

  get damage(): CustomPaintRect {
    return this.#current.damage;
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

  request(): ContractResult<PixelSurfaceNativeRequest> {
    try {
      if (this.#disposed) return disposedFailure();
      const binding = pixelSurfaceNativeBinding(this);
      if (binding === undefined)
        return pixelSurfaceFailure(new TypeError("pixel surface host authority was missing"));
      this.#assertLiveBinding(binding);
      this.#recoverPending(binding);
      if (this.#pendingRollback !== null) {
        return pixelSurfaceFailure(new TypeError("pixel surface rollback is pending"));
      }
      if (this.#payload === null) {
        return pixelSurfaceFailure(new TypeError("pixel surface bytes were already transferred"));
      }
      return contractSuccess(
        nativeRequest(
          this.#current,
          this.#payload,
          this.#current.resource,
          this.#current.frame,
          binding.capability.sessionGeneration,
          true,
        ),
      );
    } catch (cause: unknown) {
      return pixelSurfaceFailure(cause);
    }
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
      const forcedCell = options.forceCell ?? this.#current.forceCell;
      const binding = pixelSurfaceNativeBinding(this);
      if (binding !== undefined) {
        this.#assertLiveBinding(binding);
        this.#recoverPending(binding);
      }
      if (this.#cleanupPending) {
        return pixelSurfaceFailure(new TypeError("pixel surface cleanup is pending"));
      }
      if (this.#admission !== null) {
        if (forcedCell === (this.#admission.kind !== "raster"))
          return contractSuccess(this.#admission);
        return staleFailure();
      }
      if (forcedCell || binding === undefined) {
        this.#releasePayload();
        this.#admission = fallbackAdmission(
          this.#current.fallback,
          this.#current.semantic,
          forcedCell,
        );
        return contractSuccess(this.#admission);
      }
      const payload = this.#payload;
      if (payload === null)
        return pixelSurfaceFailure(new TypeError("pixel surface bytes were already transferred"));
      const request = nativeRequest(
        this.#current,
        payload,
        this.#current.resource,
        this.#current.frame,
        binding.capability.sessionGeneration,
      );
      let receipt: unknown;
      let record: PixelSurfaceNativeReceiptRecord | undefined;
      try {
        const reservation = reservePixelSurfaceNativeAdmission(this, binding, payload.byteLength);
        receipt = binding.adapter.admit(this, request, reservation);
        if (!isObjectLike(receipt))
          throw new TypeError("pixel surface native receipt was malformed");
        record = takePixelSurfaceNativeReceipt(this, binding, receipt);
        if (record.bytes !== payload.byteLength)
          throw new RangeError("pixel surface receipt byte count disagreed with payload");
        this.#assertLiveBinding(binding);
        const result = normalizeNativeAdmission(
          record.output,
          this.#current,
          binding.capability.sessionGeneration,
        );
        if (result.kind !== "raster")
          throw new TypeError("exact Kitty admission returned a fallback");
        commitPixelSurfaceNativeReceipt(receipt, record);
        this.#nativeReceipt = receipt;
        this.#admission = result;
        this.#releasePayload();
        return contractSuccess(result);
      } catch (cause: unknown) {
        if (record !== undefined && isObjectLike(receipt))
          this.#abortPending(binding, receipt, record);
        throw cause;
      }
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
      const payload = next.rgba;
      if (payload === null) throw new TypeError("pixel surface replacement bytes were missing");
      const binding = pixelSurfaceNativeBinding(this);
      if (binding !== undefined) this.#assertLiveBinding(binding);
      if (binding !== undefined) this.#recoverPending(binding);
      if (this.#cleanupPending) {
        return pixelSurfaceFailure(new TypeError("pixel surface cleanup is pending"));
      }
      if (this.#current.forceCell || binding === undefined) {
        if (this.#nativeReceipt !== null) {
          if (binding === undefined)
            throw new TypeError("pixel surface native authority was missing");
          this.#cleanupNative(binding);
        }
        this.#current = FREEZE({ ...next, rgba: null });
        this.#payload = null;
        this.#admission = fallbackAdmission(
          this.#current.fallback,
          this.#current.semantic,
          this.#current.forceCell,
        );
        return contractSuccess(this.#admission);
      }
      if (this.#nativeReceipt === null) {
        return this.#replaceWithoutActive(binding, next, payload);
      }
      return this.#replaceActive(binding, next, payload);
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
      const binding = pixelSurfaceNativeBinding(this);
      if (binding !== undefined) {
        this.#assertLiveBinding(binding);
        this.#recoverPending(binding);
      }
      if (this.#nativeReceipt !== null) {
        if (binding === undefined)
          throw new TypeError("pixel surface native authority was missing");
        this.#cleanupNative(binding);
      }
      this.#releasePayload();
      this.#disposed = true;
      return contractSuccess(FREEZE({ cleanupInvoked: this.#cleanupInvoked, disposed: true }));
    } catch (cause: unknown) {
      return pixelSurfaceFailure(cause);
    }
  }

  #replaceWithoutActive(
    binding: PixelSurfaceNativeSessionBinding,
    next: CapturedPixelSurface,
    payload: Uint8Array,
  ): ContractResult<PixelSurfaceAdmission> {
    const request = nativeRequest(
      next,
      payload,
      next.resource,
      next.frame,
      binding.capability.sessionGeneration,
    );
    let receipt: unknown;
    let record: PixelSurfaceNativeReceiptRecord | undefined;
    try {
      const reservation = reservePixelSurfaceNativeAdmission(this, binding, payload.byteLength);
      receipt = binding.adapter.admit(this, request, reservation);
      if (!isObjectLike(receipt)) throw new TypeError("pixel surface native receipt was malformed");
      record = takePixelSurfaceNativeReceipt(this, binding, receipt);
      if (record.bytes !== payload.byteLength)
        throw new RangeError("pixel surface receipt byte count disagreed with payload");
      this.#assertLiveBinding(binding);
      const result = normalizeNativeAdmission(
        record.output,
        next,
        binding.capability.sessionGeneration,
      );
      if (result.kind !== "raster")
        throw new TypeError("exact Kitty admission returned a fallback");
      commitPixelSurfaceNativeReceipt(receipt, record);
      this.#nativeReceipt = receipt;
      this.#current = FREEZE({ ...next, rgba: null });
      this.#payload = null;
      this.#admission = result;
      return contractSuccess(result);
    } catch (cause: unknown) {
      if (record !== undefined && isObjectLike(receipt))
        this.#abortPending(binding, receipt, record);
      return pixelSurfaceFailure(cause);
    }
  }

  #replaceActive(
    binding: PixelSurfaceNativeSessionBinding,
    next: CapturedPixelSurface,
    payload: Uint8Array,
  ): ContractResult<PixelSurfaceAdmission> {
    const current = this.#nativeReceipt;
    if (current === null)
      return pixelSurfaceFailure(new TypeError("pixel surface native owner was missing"));
    const request = nativeRequest(
      next,
      payload,
      next.resource,
      next.frame,
      binding.capability.sessionGeneration,
    );
    let receipt: unknown;
    let record: PixelSurfaceNativeReceiptRecord | undefined;
    try {
      const reservation = reservePixelSurfaceNativeReplacement(
        this,
        binding,
        current,
        payload.byteLength,
      );
      receipt = binding.adapter.replace(this, current, request, reservation);
      if (!isObjectLike(receipt)) throw new TypeError("pixel surface native receipt was malformed");
      record = takePixelSurfaceNativeReceipt(this, binding, receipt);
      if (record.bytes !== payload.byteLength)
        throw new RangeError("pixel surface receipt byte count disagreed with payload");
      this.#assertLiveBinding(binding);
      const result = normalizeNativeAdmission(
        record.output,
        next,
        binding.capability.sessionGeneration,
      );
      if (result.kind !== "raster")
        throw new TypeError("exact Kitty replacement returned a fallback");
      binding.adapter.commitReplace(current, receipt);
      commitPixelSurfaceReplacement(this, binding, current, receipt, record);
      this.#nativeReceipt = receipt;
      this.#current = FREEZE({ ...next, rgba: null });
      this.#payload = null;
      this.#admission = result;
      return contractSuccess(result);
    } catch (cause: unknown) {
      if (record !== undefined && isObjectLike(receipt))
        this.#abortPending(binding, receipt, record);
      return pixelSurfaceFailure(cause);
    }
  }

  #cleanupNative(binding: PixelSurfaceNativeSessionBinding): void {
    const current = this.#nativeReceipt;
    if (current === null) return;
    try {
      const cleanup = binding.adapter.cleanup(this, current);
      if (!isObjectLike(cleanup))
        throw new TypeError("pixel surface cleanup receipt was malformed");
      commitPixelSurfaceCleanup(cleanup, this, binding);
      binding.adapter.finalizeCleanup(this, current, cleanup);
      this.#nativeReceipt = null;
      this.#cleanupInvoked = true;
      this.#cleanupPending = false;
    } catch (cause: unknown) {
      this.#cleanupPending = true;
      throw cause;
    }
  }

  #abortPending(
    binding: PixelSurfaceNativeSessionBinding,
    receipt: unknown,
    record: PixelSurfaceNativeReceiptRecord,
  ): void {
    if (!isObjectLike(receipt)) return;
    try {
      binding.adapter.abort(this, receipt, record.reservation);
      discardPixelSurfaceNativeReceipt(receipt, record);
      if (this.#pendingRollback?.receipt === receipt) this.#pendingRollback = null;
    } catch (cause: unknown) {
      this.#pendingRollback = { binding, receipt, record };
      releasePixelSurfaceNativeReceiptOutput(receipt, record);
      throw new Error("pixel surface native rollback is pending", { cause });
    }
  }

  #recoverPending(binding: PixelSurfaceNativeSessionBinding): void {
    const pending = this.#pendingRollback;
    if (pending === null) {
      binding.adapter.recover(this);
      return;
    }
    if (pending.binding !== binding) {
      throw new TypeError("pixel surface rollback belonged to another native session");
    }
    this.#abortPending(binding, pending.receipt, pending.record);
  }

  #assertLiveBinding(binding: PixelSurfaceNativeSessionBinding): void {
    if (binding.adapter.isDisposed()) {
      throw new TypeError("pixel surface native session was disposed");
    }
    currentPixelSurfaceNativeCapability(binding);
  }

  #releasePayload(): void {
    this.#payload = null;
  }
}

interface PendingPixelSurfaceRollback {
  readonly binding: PixelSurfaceNativeSessionBinding;
  readonly receipt: object;
  readonly record: PixelSurfaceNativeReceiptRecord;
}

function isObjectLike(value: unknown): value is object {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

function staleFailure(): ContractResult<never> {
  return pixelSurfaceFailure(
    new TypeError("pixel surface capability or admission generation was stale"),
  );
}
