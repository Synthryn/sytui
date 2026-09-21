import type { UIActionContext } from "@sytui/jsx";

const UINT64_MAX = 18_446_744_073_709_551_615n;
const DECIMAL_IDENTIFIER = /^(?:0|[1-9][0-9]*)$/u;
const MAX_DERIVED_POINTER_DELTA = 65_536;
const CONTROLLER_KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  arrowup: "ArrowUp",
  backspace: "Backspace",
  del: "Delete",
  delete: "Delete",
  end: "End",
  enter: "Enter",
  escape: "Escape",
  esc: "Escape",
  home: "Home",
  insert: "Insert",
  left: "ArrowLeft",
  pagedown: "PageDown",
  pageup: "PageUp",
  right: "ArrowRight",
  space: " ",
  tab: "Tab",
  up: "ArrowUp",
  down: "ArrowDown",
});

interface PointerActionMetadata {
  readonly axis?: unknown;
  readonly deltaRow?: unknown;
  readonly deltaColumn?: unknown;
  readonly dy?: unknown;
}

export function pointerDeltaForContext(
  context: UIActionContext,
  options: { readonly delta?: number },
): number | undefined {
  if (context.gesture !== "scroll") return options.delta;
  const metadata = verticalPointerMetadata(context);
  if (metadata === null) return undefined;
  if (options.delta !== undefined) return options.delta;
  return derivedPointerDelta(metadata);
}

function verticalPointerMetadata(
  context: UIActionContext,
): PointerActionMetadata | null | undefined {
  const candidate = (context as UIActionContext & { readonly pointer?: unknown }).pointer;
  if (candidate === undefined) return undefined;
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
    return null;
  }
  const metadata = candidate as PointerActionMetadata;
  if (metadata.axis !== undefined && metadata.axis !== "vertical") return null;
  if (metadata.deltaColumn !== undefined) {
    if (typeof metadata.deltaColumn !== "number" || !Number.isFinite(metadata.deltaColumn)) {
      return null;
    }
    if (Math.trunc(metadata.deltaColumn) !== 0) return null;
  }
  return metadata;
}

function derivedPointerDelta(metadata: PointerActionMetadata | undefined): number | undefined {
  if (metadata === undefined) return undefined;
  const raw = metadata.deltaRow ?? metadata.dy;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const delta = Math.trunc(raw);
  if (delta === 0) return undefined;
  return Math.min(MAX_DERIVED_POINTER_DELTA, Math.max(-MAX_DERIVED_POINTER_DELTA, delta));
}

export function controllerKeyName(key: string): string {
  return CONTROLLER_KEY_ALIASES[key.toLowerCase()] ?? key;
}

export function controllerModifiers(
  contextModifiers: UIActionContext["modifiers"],
  sequenceModifiers: readonly ("alt" | "control" | "meta" | "shift")[] | undefined,
): readonly ("alt" | "control" | "meta" | "shift")[] | undefined {
  return contextModifiers === undefined || contextModifiers.length === 0
    ? (sequenceModifiers ?? contextModifiers)
    : contextModifiers;
}

export function isActivationKey(key: string): boolean {
  return key === "Enter" || key === "enter" || key === " " || key === "space";
}

export function matchesActionId(received: string, raw: string): boolean {
  return received === raw || received === canonicalIdentifier(raw);
}

/** Match the canonical action IDs emitted by the scene projector. */
export function canonicalIdentifier(value: string): string {
  if (DECIMAL_IDENTIFIER.test(value)) return String(BigInt(value));
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & UINT64_MAX;
  }
  return String(hash === 0n || hash === 1n ? 2n : hash);
}
