import type {
  MediaBounds,
  MediaCapabilityHandoff,
  MediaCapabilityHandoffOptions,
  MediaLease,
  MediaSource,
} from "./media.ts";
import { acquireMediaLease } from "./media-handoff-admission.ts";
import { isReceipt, type MediaLeaseImpl } from "./media-handoff-model.ts";
import { isValidGeneration, validateHandoffOptions } from "./media-handoff-validation.ts";
import { MediaCleanupError } from "./media-contract.ts";

/**
 * Creates a lifecycle-safe handoff for a terminal host. The host callback is
 * the only component allowed to decode or encode a media payload.
 */
export function createMediaCapabilityHandoff(
  options: MediaCapabilityHandoffOptions,
): MediaCapabilityHandoff {
  const validatedOptions = validateHandoffOptions(options);
  const acquireHostLease = validatedOptions.acquire;
  const capabilities = validatedOptions.capabilities;
  const active = new Set<MediaLeaseImpl>();
  const activeIds = new Set<string>();
  let disposed = false;
  return Object.freeze({
    capabilities,
    acquire(
      source: MediaSource,
      bounds: MediaBounds,
      generation?: string,
      callerSignal?: AbortSignal,
    ): MediaLease | null {
      if (disposed || !capabilities.images) return null;
      if (capabilities.profile === "cell") return null;
      if (!isValidGeneration(generation)) return null;
      return acquireMediaLease({
        acquireHostLease,
        active,
        activeIds,
        bounds,
        capabilities,
        callerSignal,
        generation,
        source,
      });
    },
    dispose(): void {
      if (disposed && active.size === 0) return;
      disposed = true;
      const failures: unknown[] = [];
      const released: string[] = [];
      for (const lease of active) {
        try {
          lease.release();
          released.push(lease.id);
        } catch (cause: unknown) {
          failures.push(cause);
        }
      }
      const unresolved = [...active].map((lease) => lease.releaseReceipt()).filter(isReceipt);
      if (failures.length > 0 || unresolved.length > 0) {
        const receipt = Object.freeze({
          released: Object.freeze(released),
          unresolved: Object.freeze(unresolved),
        });
        throw new MediaCleanupError(failures, receipt);
      }
    },
  });
}
