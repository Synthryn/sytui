import { supportedControllerInputModifiers } from "./input-text-utils.ts";
import type { SytuiInputKeyEvent } from "./public-types.ts";
import type { SytuiInputBinding, SytuiTextInputController } from "./input-binding.ts";
import {
  clipboardInputFailure,
  clipboardOperationFailure,
  invokeClipboardRead,
  invokeClipboardWrite,
  isBoundedClipboardText,
  malformedClipboardCapabilityFailure,
  validatePublicClipboardCapability,
} from "./input-clipboard-boundary.ts";
import { clipboardOperationOptions } from "./input-clipboard-lifecycle.ts";
import type { ClipboardBindingLifecycle } from "./input-clipboard.ts";

type ControllerInputModifier = "alt" | "control" | "meta" | "shift";

type SytuiControllerInput = Readonly<{
  readonly kind: "command";
  readonly commandId: string;
  readonly text?: string;
}>;

interface SytuiControllerError {
  readonly code: string;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted?: true;
}

interface SytuiControllerDispatchResult {
  readonly ok: boolean;
  readonly error?: SytuiControllerError;
}

export function dispatchClipboardKey(
  binding: SytuiInputBinding,
  event: SytuiInputKeyEvent,
): boolean | undefined {
  const operation = clipboardOperation(event);
  if (operation === undefined || operation === "paste") return undefined;
  const clipboard = binding.clipboard;
  if (clipboard === undefined) return undefined;

  if (operation === "copy") {
    const writer = clipboard.copy;
    const copy = binding.controller.copy;
    if (writer === undefined || copy === undefined) return undefined;
    const result = copy.call(binding.controller);
    if (!result.ok) {
      const received = `${result.error.code}: ${result.error.received.join(", ")}`;
      throw clipboardInputFailure(
        "a copy-capable text input controller",
        received,
        result.error.remedy,
      );
    }
    if (!isBoundedClipboardText(result.value)) {
      throw clipboardInputFailure(
        "clipboard text within the text input limit",
        "unbounded or malformed text",
        "return well-formed UTF-16 text no longer than 65536 code units",
      );
    }
    if (result.value.length === 0) return true;
    return writer(result.value) === true;
  }

  const writer = clipboard.cut;
  const cut = binding.controller.cut;
  if (writer === undefined || cut === undefined) return undefined;
  let writerCalled = false;
  let accepted = false;
  const result = cut.call(binding.controller, (text) => {
    writerCalled = true;
    if (!isBoundedClipboardText(text)) return false;
    accepted = writer(text) === true;
    return accepted;
  });
  if (!result.ok) {
    const received = `${result.error.code}: ${result.error.received.join(", ")}`;
    throw clipboardInputFailure(
      "a cut-capable text input controller",
      received,
      result.error.remedy,
    );
  }
  return writerCalled ? accepted : true;
}

export async function dispatchClipboardKeyAsync(
  binding: SytuiInputBinding,
  event: SytuiInputKeyEvent,
  lifecycle: ClipboardBindingLifecycle,
): Promise<boolean | undefined> {
  const operation = clipboardOperation(event);
  if (operation === undefined) return undefined;
  const clipboard = binding.clipboard;
  const rawCapability = clipboard?.capability;
  if (rawCapability === undefined) return dispatchClipboardKey(binding, event);
  if (clipboard === undefined) return undefined;
  const capability = validatePublicClipboardCapability(rawCapability);
  if (capability === null) throw malformedClipboardCapabilityFailure();
  const readText = capability.readText;
  const writeText = capability.writeText;
  if (
    (operation === "paste" && readText === undefined) ||
    (operation !== "paste" && writeText === undefined)
  ) {
    return dispatchClipboardKey(binding, event);
  }
  const pending = lifecycle.begin(binding, event.routeGeneration);
  if (pending === null) return true;
  try {
    const options = clipboardOperationOptions(
      clipboard,
      capability,
      event.routeGeneration,
      pending,
    );
    if (options === null) return true;
    if (operation === "paste") {
      if (readText === undefined) return dispatchClipboardKey(binding, event);
      const read = await invokeClipboardRead(capability, readText, options);
      if (!read.ok) return clipboardOperationFailure(read.error.code, read.error.remedy);
      if (pending.controller.signal.aborted || !lifecycle.isCurrent(pending)) return true;
      return dispatchInputController(binding.controller, {
        kind: "command",
        commandId: "input.paste",
        text: read.value.text,
      });
    }
    const copied = binding.controller.copy;
    if (copied === undefined) return undefined;
    const copiedResult = copied.call(binding.controller);
    if (!copiedResult.ok) return controllerClipboardFailure(copiedResult.error);
    if (!isBoundedClipboardText(copiedResult.value)) {
      throw clipboardInputFailure(
        "clipboard text within the text input limit",
        "unbounded or malformed text",
        "return well-formed UTF-16 text no longer than 65536 code units",
      );
    }
    if (copiedResult.value.length === 0) return true;
    if (writeText === undefined) return dispatchClipboardKey(binding, event);
    const written = await invokeClipboardWrite(capability, writeText, copiedResult.value, options);
    if (!written.ok) return clipboardOperationFailure(written.error.code, written.error.remedy);
    if (pending.controller.signal.aborted || !lifecycle.isCurrent(pending)) return true;
    if (operation === "copy") return true;
    const cut = binding.controller.cut;
    if (cut === undefined) return undefined;
    const cutResult = cut.call(binding.controller, () => true);
    if (!cutResult.ok) return controllerClipboardFailure(cutResult.error);
    return true;
  } finally {
    lifecycle.finish(pending);
  }
}

function clipboardOperation(event: SytuiInputKeyEvent): "copy" | "cut" | "paste" | undefined {
  if (event.eventType === "release" || (event.text !== undefined && event.text.length > 0)) {
    return undefined;
  }
  const modifiers = supportedControllerInputModifiers(event.modifiers);
  if (modifiers === null) return undefined;
  const hasControl = modifiers.includes("control");
  const hasMeta = modifiers.includes("meta");
  if (
    modifiers.includes("shift") ||
    modifiers.includes("alt") ||
    hasControl === hasMeta ||
    new Set<ControllerInputModifier>(modifiers).size !== modifiers.length
  ) {
    return undefined;
  }
  const key = (event.baseLayoutKey ?? event.shiftedKey ?? event.key).toLowerCase();
  if (key === "c") return "copy";
  if (key === "x") return "cut";
  if (key === "v") return "paste";
  return undefined;
}

function controllerClipboardFailure(error: SytuiControllerError): never {
  const received = `${error.code}: ${error.received.join(", ")}`;
  throw clipboardInputFailure("a usable text input controller", received, error.remedy);
}

function dispatchInputController(
  controller: SytuiTextInputController,
  input: SytuiControllerInput,
): boolean {
  const result = controller.dispatch(input) as SytuiControllerDispatchResult;
  if (!result.ok) {
    const error = result.error;
    if (error === undefined) {
      throw clipboardInputFailure(
        "a bounded text input controller dispatch",
        "missing controller error",
        "return a complete controller result",
      );
    }
    throw clipboardInputFailure(
      "a bounded text input controller dispatch",
      `${error.code}: ${error.received.join(", ")}`,
      error.remedy,
    );
  }
  return true;
}
