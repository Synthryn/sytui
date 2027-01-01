import { isFunction, isRecord } from "../runtime/guards.ts";
import type { NativeSessionReceiverGuard } from "./native-loaded-session.ts";
import type { NativeInputTarget, NativeSessionHandle } from "./native-public-types.ts";
import type { NativeSessionValue } from "./native-session-types.ts";

/** One computed style value of a node. */
export type NativeComputedStyleValue =
  /** `#rrggbb`, or `#rrggbbaa` when not opaque; before anything is blended. */
  | Readonly<{ kind: "color"; color: string }>
  /** A used length; `cells` is `null` where layout never counts it in cells, as a corner radius. */
  | Readonly<{ kind: "length"; cells: number | null; pixels: number }>
  | Readonly<{ kind: "number"; number: number }>
  | Readonly<{ kind: "keyword"; keyword: string }>
  /** Empty where the parts are not plain values. */
  | Readonly<{ kind: "list"; items: readonly NativeComputedStyleValue[] }>;

/** Values by CSS property name, `null` where the engine does not know one on the node. */
export type NativeComputedStyle = Readonly<Record<string, NativeComputedStyleValue | null>>;

/** The read as a loaded session carries it; absent when the artifact predates it. */
interface ComputedStyleSession {
  readonly readComputedStyle?: (node: NativeInputTarget) => NativeComputedStyle;
}

/**
 * Read the computed style values of one node as the last frame left them: inheritance, theme, state
 * variants and running transitions included, lengths as layout used them. `node` is the host handle
 * of the node, on screen or clipped away. `null` when the native artifact predates the read; throws
 * for an unknown node and before the first committed frame.
 */
export function readNativeComputedStyle(
  session: NativeSessionHandle & ComputedStyleSession,
  node: NativeInputTarget,
): NativeComputedStyle | null {
  return session.readComputedStyle?.(node) ?? null;
}

export function installNativeLoadedComputedStyleMethod(
  target: NativeSessionHandle,
  handle: NativeSessionHandle & ComputedStyleSession,
  receiverGuard: NativeSessionReceiverGuard,
): void {
  if (handle.readComputedStyle === undefined) return;
  Object.defineProperty(target, "readComputedStyle", {
    value: function (this: unknown, node: NativeInputTarget) {
      receiverGuard(this);
      return handle.readComputedStyle?.(node);
    },
  });
}

export function nativeOptionalComputedStyleMethod(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): ComputedStyleSession {
  const read = value.readComputedStyle;
  if (!isFunction(read)) return {};
  return {
    readComputedStyle: function (this: unknown, node: NativeInputTarget): NativeComputedStyle {
      receiverGuard(this);
      const style = computedStyle(read.call(value, node));
      if (style === undefined) {
        throw invalidArtifact("native computed style has an unknown shape", artifactPath);
      }
      return style;
    },
  };
}

function computedStyle(properties: unknown): NativeComputedStyle | undefined {
  if (!Array.isArray(properties)) return undefined;
  const style: Record<string, NativeComputedStyleValue | null> = {};
  for (const entry of properties as readonly unknown[]) {
    if (!isRecord(entry) || typeof entry.property !== "string") return undefined;
    const value = entry.value ?? null;
    const read = value === null ? null : computedValue(value);
    if (read === undefined) return undefined;
    style[entry.property] = read;
  }
  return Object.freeze(style);
}

function computedValue(value: unknown): NativeComputedStyleValue | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, color, pixels, number, keyword, items } = value;
  const cells = value.cells ?? null;
  if (kind === "color" && typeof color === "string") return Object.freeze({ kind, color });
  if (kind === "number" && typeof number === "number") return Object.freeze({ kind, number });
  if (kind === "keyword" && typeof keyword === "string") return Object.freeze({ kind, keyword });
  if (kind === "length" && typeof pixels === "number") {
    if (cells !== null && typeof cells !== "number") return undefined;
    return Object.freeze({ kind, cells, pixels });
  }
  if (kind !== "list" || !Array.isArray(items)) return undefined;
  const read = items.map(computedValue);
  return read.every((item) => item !== undefined)
    ? Object.freeze({ kind, items: Object.freeze(read) })
    : undefined;
}
