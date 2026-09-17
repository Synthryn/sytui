import {
  createFacadeInteractionHost,
  type InputInteractionHostOptions,
  type TerminalDimensions,
} from "@sytui/host-node";
import type { SytuiRunSignal } from "./facade-types.ts";
import {
  createSytuiInteractionSurface,
  type createSytuiInteractionLifecycle,
} from "./app-lifecycle.ts";
import type { createActionInteractionOptions } from "./input-binding.ts";
import type { SytuiCompiledKeymap } from "./public-types.ts";
import type { TextSelectionController } from "@sytui/controllers";
import { createPublicSelectionPointerBridge } from "./public-interaction-selection.ts";

type CustomInteractionHandlers = Readonly<{
  readonly onKey?: unknown;
  readonly onKeyAsync?: unknown;
  readonly onMouse?: unknown;
  readonly onMouseAsync?: unknown;
}>;

export function createPublicInteraction(
  existingInteractionOptions: InputInteractionHostOptions | undefined,
  interactionOptions: ReturnType<typeof createActionInteractionOptions>,
  dimensions: TerminalDimensions,
  configuredKeymap: SytuiCompiledKeymap | null,
  onInterrupt: (signal: SytuiRunSignal) => void,
  interactionLifecycle: ReturnType<typeof createSytuiInteractionLifecycle>,
  onNativeResize: (columns: number, rows: number) => void,
  onLifecycleInvalidate: () => void,
  textSelection?: TextSelectionController,
  onSelectionChange: () => void = () => undefined,
  customInteractionOptions: CustomInteractionHandlers | undefined = existingInteractionOptions,
): readonly [
  ReturnType<typeof createFacadeInteractionHost>,
  ReturnType<typeof createSytuiInteractionSurface>,
  (operation: () => Promise<void>) => Promise<void>,
] {
  let nativeResizeSuppressed = 0;
  let seedingViewport = true;
  const onKey = interactionOptions?.onKey ?? existingInteractionOptions?.onKey;
  const onKeyAsync = interactionOptions?.onKeyAsync ?? existingInteractionOptions?.onKeyAsync;
  const onMouse = interactionOptions?.onMouse ?? existingInteractionOptions?.onMouse;
  const onMouseAsync = interactionOptions?.onMouseAsync ?? existingInteractionOptions?.onMouseAsync;
  // Action adapters can add synchronous widget fallbacks around an async-only
  // public callback; precedence must inspect the original callback pair.
  const asyncOnlyCustomKey =
    customInteractionOptions?.onKey === undefined &&
    customInteractionOptions?.onKeyAsync !== undefined;
  const asyncOnlyCustomMouse =
    customInteractionOptions?.onMouse === undefined &&
    customInteractionOptions?.onMouseAsync !== undefined;
  const selectionPointerBridge =
    textSelection === undefined
      ? undefined
      : createPublicSelectionPointerBridge(textSelection, onMouse, onMouseAsync, onSelectionChange);
  const interaction = createFacadeInteractionHost(
    {
      ...existingInteractionOptions,
      ...interactionOptions,
      ...(textSelection === undefined
        ? {}
        : {
            ...(asyncOnlyCustomKey
              ? { onKey: undefined }
              : {
                  onKey: (event) => {
                    const customHandled = onKey?.(event);
                    if (customHandled === true) return true;
                    if (!textSelection.active && !textSelection.focused) return false;
                    const selected = textSelection.dispatchKeyboard(event);
                    if (selected.changed) onSelectionChange();
                    return selected.handled;
                  },
                }),
            onKeyAsync: async (event) => {
              const customHandled =
                onKeyAsync === undefined ? onKey?.(event) : await onKeyAsync(event);
              if (customHandled === true) return true;
              if (!textSelection.active && !textSelection.focused) return false;
              const selected = textSelection.dispatchKeyboard(event);
              if (selected.changed) onSelectionChange();
              return selected.handled;
            },
            ...(asyncOnlyCustomMouse
              ? { onMouse: undefined }
              : {
                  onMouse: selectionPointerBridge?.onMouse,
                }),
            onMouseAsync: selectionPointerBridge?.onMouseAsync,
          }),
      onResize: (event): void => {
        if (seedingViewport) return;
        existingInteractionOptions?.onResize?.(event);
        if (nativeResizeSuppressed === 0) onNativeResize(event.columns, event.rows);
      },
      onLifecycleInvalidate,
      lifecycle: interactionLifecycle,
      ...(configuredKeymap === null
        ? {}
        : {
            compositeKeyRouterOptions: Object.freeze({
              timeoutMs: configuredKeymap.timeoutMs,
            }),
          }),
    },
    dimensions,
  );
  seedingViewport = false;
  const surface = createSytuiInteractionSurface(interaction, onInterrupt, interactionLifecycle);
  const selectionSurface = selectionPointerBridge?.wrap(surface) ?? surface;
  return Object.freeze([
    interaction,
    selectionSurface,
    async (operation): Promise<void> => {
      nativeResizeSuppressed += 1;
      try {
        await operation();
      } finally {
        nativeResizeSuppressed -= 1;
      }
    },
  ]);
}
