import type { SelectionInputDecision } from "./selection-paint.ts";
import { createFacadeInteractionHost } from "./host/facade.ts";
import type {
  InputInteractionHost,
  InputKeyEvent,
  InputInteractionHostOptions,
  InputInteractionReceipt,
  InputEvent,
  TerminalAppInputAdmissionPolicy,
  TerminalAppInputRouteIdentity,
  TerminalDimensions,
} from "./host/index.ts";
import type { DirectInputHooks } from "./direct-events.ts";
import type { SytuiRunSignal } from "./facade-types.ts";
import {
  createSytuiInteractionSurface,
  type createSytuiInteractionLifecycle,
} from "./app-lifecycle.ts";
import type { createActionInteractionOptions } from "./input-binding.ts";
import type { SytuiCompiledKeymap } from "./public-types.ts";
import type { TextSelectionController } from "./controllers/index.ts";
import { createPublicSelectionPointerBridge } from "./public-interaction-selection.ts";

type CustomInteractionHandlers = Readonly<{
  readonly onKey?: unknown;
  readonly onKeyAsync?: unknown;
  readonly onMouse?: unknown;
  readonly onMouseAsync?: unknown;
}>;

export type PublicNativePointerAdmission = Readonly<{
  readonly owner: "host" | "native";
  readonly lease: "acknowledged" | "not-required" | "unacknowledged";
  readonly route: TerminalAppInputRouteIdentity;
}>;

function createSelectionKeyAsync(
  textSelection: TextSelectionController,
  onKey: InputInteractionHostOptions["onKey"],
  onKeyAsync: InputInteractionHostOptions["onKeyAsync"],
  onSelectionChange: (decision: SelectionInputDecision) => void,
): NonNullable<InputInteractionHostOptions["onKeyAsync"]> {
  return async (event) => {
    const customHandled = onKeyAsync === undefined ? onKey?.(event) : await onKeyAsync(event);
    if (customHandled === true) return true;
    if (!textSelection.active && !textSelection.focused) return false;
    const selected = textSelection.dispatchKeyboard(event);
    if (selected.handled)
      onSelectionChange({ event, handled: selected.handled, changed: selected.changed });
    return selected.handled;
  };
}

type AppInputHandlers = {
  readonly [Key in "onKey" | "onKeyAsync" | "onMouse" | "onMouseAsync"]:
    | InputInteractionHostOptions[Key]
    | undefined;
};

function createSelectionHandlers(
  textSelection: TextSelectionController,
  { onKey, onKeyAsync, onMouse, onMouseAsync }: AppInputHandlers,
  custom: CustomInteractionHandlers | undefined,
  onSelectionChange: (decision: SelectionInputDecision) => void,
) {
  // Action adapters can add synchronous widget fallbacks around an async-only
  // public callback; precedence must inspect the original callback pair.
  const asyncOnlyKey = custom?.onKey === undefined && custom?.onKeyAsync !== undefined;
  const asyncOnlyMouse = custom?.onMouse === undefined && custom?.onMouseAsync !== undefined;
  const pointer = createPublicSelectionPointerBridge(
    textSelection,
    onMouse,
    onMouseAsync,
    onSelectionChange,
  );
  const dispatchKey: NonNullable<InputInteractionHostOptions["onKey"]> = (event) => {
    const customHandled = onKey?.(event);
    if (customHandled === true) return true;
    if (!textSelection.active && !textSelection.focused) return false;
    return dispatchSelectionKeyboard(textSelection, event, onSelectionChange);
  };
  return {
    onKey: asyncOnlyKey ? undefined : dispatchKey,
    onKeyAsync: createSelectionKeyAsync(textSelection, onKey, onKeyAsync, onSelectionChange),
    onMouse: asyncOnlyMouse ? undefined : pointer.onMouse,
    onMouseAsync: pointer.onMouseAsync,
    onPointerContinuation: pointer.onPointerContinuation,
  };
}

export interface PublicInteractionInput {
  readonly existingInteractionOptions: InputInteractionHostOptions | undefined;
  readonly interactionOptions: ReturnType<typeof createActionInteractionOptions>;
  readonly dimensions: TerminalDimensions;
  readonly configuredKeymap: SytuiCompiledKeymap | null;
  readonly onInterrupt: (signal: SytuiRunSignal) => void;
  readonly interactionLifecycle: ReturnType<typeof createSytuiInteractionLifecycle>;
  readonly onNativeResize: (columns: number, rows: number) => void;
  readonly onLifecycleInvalidate: () => void;
  readonly textSelection?: TextSelectionController | undefined;
  readonly onSelectionChange?: (decision: SelectionInputDecision) => void;
  readonly customInteractionOptions?: CustomInteractionHandlers | undefined;
  readonly initiallyAdmitted?: boolean;
  readonly directKeys?: DirectInputHooks | undefined;
}

export function createPublicInteraction({
  existingInteractionOptions,
  interactionOptions,
  dimensions,
  configuredKeymap,
  onInterrupt,
  interactionLifecycle,
  onNativeResize,
  onLifecycleInvalidate,
  textSelection,
  onSelectionChange = () => undefined,
  customInteractionOptions = existingInteractionOptions,
  initiallyAdmitted = true,
  directKeys,
}: PublicInteractionInput): readonly [
  ReturnType<typeof createFacadeInteractionHost>,
  ReturnType<typeof createSytuiInteractionSurface>,
  (operation: () => Promise<void>) => Promise<void>,
  (admitted: boolean, admission?: PublicNativePointerAdmission | null) => void,
  TerminalAppInputAdmissionPolicy,
] {
  let nativeResizeSuppressed = 0;
  let seedingViewport = true;
  const onKey = interactionOptions?.onKey ?? existingInteractionOptions?.onKey;
  const onKeyAsync = interactionOptions?.onKeyAsync ?? existingInteractionOptions?.onKeyAsync;
  const onMouse = interactionOptions?.onMouse ?? existingInteractionOptions?.onMouse;
  const onMouseAsync = interactionOptions?.onMouseAsync ?? existingInteractionOptions?.onMouseAsync;
  const selectionHandlers =
    textSelection === undefined
      ? {}
      : createSelectionHandlers(
          textSelection,
          { onKey, onKeyAsync, onMouse, onMouseAsync },
          customInteractionOptions,
          onSelectionChange,
        );
  const interaction = createFacadeInteractionHost(
    {
      ...existingInteractionOptions,
      ...interactionOptions,
      ...(directKeys === undefined
        ? {}
        : { keyboardContext: (published) => directKeys.keyboardContext(published) }),
      ...selectionHandlers,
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
  let pointerInputAdmitted = initiallyAdmitted;
  let nativePointerAdmission: PublicNativePointerAdmission | null = null;
  const setPointerInputAdmission = (
    admitted: boolean,
    admission: PublicNativePointerAdmission | null = null,
  ): void => {
    pointerInputAdmitted = admitted;
    nativePointerAdmission = admission;
  };
  const admitHostInput = createHostInputAdmission(() => nativePointerAdmission);
  gatePointerInput(interaction, () => pointerInputAdmitted);
  seedingViewport = false;
  const surface = createSytuiInteractionSurface(
    interaction,
    onInterrupt,
    interactionLifecycle,
    directKeys,
  );
  return Object.freeze([
    interaction,
    surface,
    async (operation): Promise<void> => {
      nativeResizeSuppressed += 1;
      try {
        await operation();
      } finally {
        nativeResizeSuppressed -= 1;
      }
    },
    setPointerInputAdmission,
    admitHostInput,
  ]);
}

type InteractionDispatchResult = ReturnType<InputInteractionHost["dispatch"]>;

export function createHostInputAdmission(
  admissionState: () => PublicNativePointerAdmission | null,
): TerminalAppInputAdmissionPolicy {
  return (events, route) => {
    const admission = admissionState();
    const admitted = events.filter((event) => {
      if (event.type !== "mouse") return true;
      if (event.routeGeneration !== route.routeGeneration) return false;
      if (admission === null || admission.owner === "host") return true;
      if (admission.lease === "unacknowledged") return false;
      // A native worker ACK cannot carry across a route or capability epoch change.
      return admission.lease !== "acknowledged" || sameInputRoute(admission.route, route);
    });
    return admitted.length === events.length ? events : Object.freeze(admitted);
  };
}

function sameInputRoute(
  left: TerminalAppInputRouteIdentity,
  right: TerminalAppInputRouteIdentity,
): boolean {
  return (
    left.route === right.route &&
    left.routeGeneration === right.routeGeneration &&
    left.epoch === right.epoch
  );
}

/** Filter mouse events at this app's host/native dispatch handoff. */
function gatePointerInput(interaction: InputInteractionHost, admitted: () => boolean): void {
  const dispatch = interaction.dispatch.bind(interaction);
  const dispatchAsync = interaction.dispatchAsync.bind(interaction);
  const dispatchBatch = interaction.dispatchBatch.bind(interaction);
  const dispatchBatchAsync = interaction.dispatchBatchAsync.bind(interaction);

  interaction.dispatch = (event) =>
    !admitted() && event.type === "mouse"
      ? ignoredPointerResult(interaction, event)
      : dispatch(event);
  interaction.dispatchAsync = (event) =>
    !admitted() && event.type === "mouse"
      ? Promise.resolve(ignoredPointerResult(interaction, event))
      : dispatchAsync(event);
  interaction.dispatchBatch = (events) => {
    if (admitted()) return dispatchBatch(events);
    const nonPointerEvents = events.filter((event) => event.type !== "mouse");
    return preservePointerResultOrder(events, dispatchBatch(nonPointerEvents), interaction);
  };
  interaction.dispatchBatchAsync = async (events) => {
    if (admitted()) return dispatchBatchAsync(events);
    const nonPointerEvents = events.filter((event) => event.type !== "mouse");
    return preservePointerResultOrder(
      events,
      await dispatchBatchAsync(nonPointerEvents),
      interaction,
    );
  };
}

function preservePointerResultOrder(
  events: readonly InputEvent[],
  dispatched: readonly InteractionDispatchResult[],
  interaction: InputInteractionHost,
): readonly InteractionDispatchResult[] {
  let dispatchedIndex = 0;
  return Object.freeze(
    events.map((event) => {
      if (event.type === "mouse") return ignoredPointerResult(interaction, event);
      const result = dispatched[dispatchedIndex];
      if (result === undefined) {
        throw new Error("interaction dispatch omitted a non-pointer input result");
      }
      dispatchedIndex += 1;
      return result;
    }),
  );
}

function ignoredPointerResult(
  interaction: InputInteractionHost,
  event: InputEvent,
): InteractionDispatchResult {
  const snapshot = interaction.snapshot;
  const value: InputInteractionReceipt = Object.freeze({
    command: null,
    event,
    handled: false,
    keyboard: null,
    pointer: null,
    route: "ignored",
    targetId: null,
    terminalFocused: snapshot.terminalFocused,
    viewport: snapshot.viewport,
  });
  return Object.freeze({ ok: true, value });
}

function dispatchSelectionKeyboard(
  controller: TextSelectionController,
  event: InputKeyEvent,
  decision: (decision: SelectionInputDecision) => void,
): boolean {
  const selected = controller.dispatchKeyboard(event);
  if (selected.handled) decision({ event, handled: selected.handled, changed: selected.changed });
  return selected.handled;
}
