import {
  type ClipboardCapability,
  type ClipboardOperationOptions,
  type ClipboardReadReceipt,
  type ClipboardResult,
  type ClipboardWriteReceipt,
} from "./controllers/index.ts";
import type { SytuiInputBinding } from "./input-binding.ts";

/** Result of a synchronous application-owned clipboard write. */
export type SytuiInputClipboardWriter = (text: string) => boolean | undefined;

/** The async capability accepted by a public input binding. */
export type SytuiInputClipboardCapability = Partial<
  Pick<ClipboardCapability, "readText" | "writeText">
> &
  Readonly<{
    /** The route identity used by route-scoped host adapters, when known. */
    readonly route?: ClipboardCapability["route"];
  }>;

/** Result returned by a public clipboard capability operation. */
export type SytuiInputClipboardResult<Value> = ClipboardResult<Value>;

export type SytuiInputClipboardReadReceipt = ClipboardReadReceipt;
export type SytuiInputClipboardWriteReceipt = ClipboardWriteReceipt;
export type SytuiInputClipboardOperationOptions = ClipboardOperationOptions;

/** Optional clipboard integration for a bound text input. */
export interface SytuiInputClipboard {
  readonly copy?: SytuiInputClipboardWriter;
  readonly cut?: SytuiInputClipboardWriter;
  /** Async route-aware capability used for copy, cut, and Ctrl-V paste. */
  readonly capability?: SytuiInputClipboardCapability;
  /** Defaults applied to every capability operation from this binding. */
  readonly options?: SytuiInputClipboardOperationOptions;
}

export interface PendingClipboardOperation {
  readonly binding: SytuiInputBinding;
  readonly routeGeneration: string;
  readonly revision: bigint | null;
  readonly selectionStart: number | null;
  readonly selectionEnd: number | null;
  readonly wasFocused: boolean;
  readonly controller: AbortController;
}

export interface ClipboardBindingLifecycle {
  readonly hasAsyncCapability: boolean;
  synchronize(routeGeneration: string, focused: SytuiInputBinding | undefined): void;
  begin(binding: SytuiInputBinding, routeGeneration: string): PendingClipboardOperation | null;
  finish(operation: PendingClipboardOperation): void;
  isCurrent(operation: PendingClipboardOperation): boolean;
  dispose(): void;
}

export { dispatchClipboardKey, dispatchClipboardKeyAsync } from "./input-clipboard-dispatch.ts";

export {
  cleanupInputBindingOperations,
  createClipboardBindingLifecycle,
  inheritClipboardBindingLifecycle,
  registerClipboardBindingLifecycle,
} from "./input-clipboard-lifecycle.ts";
