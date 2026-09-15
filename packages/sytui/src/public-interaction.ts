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
): readonly [
  ReturnType<typeof createFacadeInteractionHost>,
  ReturnType<typeof createSytuiInteractionSurface>,
  (operation: () => Promise<void>) => Promise<void>,
] {
  let nativeResizeSuppressed = 0;
  let seedingViewport = true;
  const interaction = createFacadeInteractionHost(
    {
      ...existingInteractionOptions,
      ...interactionOptions,
      ...(textSelection === undefined
        ? {}
        : {
            onKeyAsync: async (event) => {
              const selected = textSelection.dispatchKeyboard(event);
              if (selected.changed) onSelectionChange();
              if (selected.handled) return true;
              return interactionOptions?.onKeyAsync?.(event) ?? interactionOptions?.onKey?.(event);
            },
            onMouseAsync: async (event) => {
              const selected = textSelection.dispatchPointer(event);
              if (selected.changed) onSelectionChange();
              if (selected.handled) return true;
              return (
                interactionOptions?.onMouseAsync?.(event) ?? interactionOptions?.onMouse?.(event)
              );
            },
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
  return Object.freeze([
    interaction,
    createSytuiInteractionSurface(interaction, onInterrupt, interactionLifecycle),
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
