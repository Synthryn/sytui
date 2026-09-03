import type { NativeCommitAcknowledgement, NativeCommitContext } from "./native.ts";
import { cloneNativeCommitContext } from "./native-recovery-snapshot.ts";

/** Raw typed records emitted by the native custom PaintIR registry. */
export interface NativeCustomPaintColor {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha?: number | null;
}

export interface NativeCustomPaintPoint {
  readonly x: number;
  readonly y: number;
}

export interface NativeCustomPaintRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface NativeCustomPaintPathCommand {
  readonly kind: string;
  readonly point?: NativeCustomPaintPoint | null;
  readonly control?: NativeCustomPaintPoint | null;
  readonly controlA?: NativeCustomPaintPoint | null;
  readonly controlB?: NativeCustomPaintPoint | null;
  readonly to?: NativeCustomPaintPoint | null;
}

export interface NativeCustomPaintPayload {
  readonly kind: string;
  readonly color?: NativeCustomPaintColor | null;
  readonly text?: string | null;
  readonly commands?: readonly NativeCustomPaintPathCommand[] | null;
  readonly fill?: NativeCustomPaintColor | null;
}

export interface NativeCustomPaintCellFallback {
  readonly kind: string;
  readonly color?: NativeCustomPaintColor | null;
  readonly text?: string | null;
  readonly foreground?: NativeCustomPaintColor | null;
  readonly background?: NativeCustomPaintColor | null;
}

export interface NativeCustomPaintFallback {
  readonly kind: string;
  readonly cell?: NativeCustomPaintCellFallback | null;
  readonly capability?: string | null;
}

export interface NativeCustomPaintSemantics {
  readonly role: string;
  readonly label: string;
  readonly value?: string | null;
  readonly description?: string | null;
}

export interface NativeCustomPaintRegistrationInput {
  readonly id: string;
  readonly revision: string;
  readonly payload: string;
  readonly fallback?: NativeCustomPaintFallback | null;
}

export interface NativeCustomPaintRegistration {
  readonly contractId?: string;
  readonly contract_id?: string;
  readonly id: string;
  readonly revision: string;
  readonly payload: string;
  readonly fallback?: NativeCustomPaintFallback | null;
}

export interface NativeCustomPaintNodeRequest {
  readonly id: string;
  readonly revision: string;
  readonly payload: NativeCustomPaintPayload;
  readonly bounds: NativeCustomPaintRect;
  readonly clip?: NativeCustomPaintRect | null;
  readonly damage: NativeCustomPaintRect;
  readonly semantics: NativeCustomPaintSemantics;
}

/** Complete value accepted by the retained custom-paint mutation boundary. */
export interface NativeCustomPaintNodeValue {
  readonly id: string;
  readonly revision: string;
  readonly payload: NativeCustomPaintPayload;
  readonly bounds: NativeCustomPaintRect;
  readonly clip?: NativeCustomPaintRect | null;
  readonly damage: NativeCustomPaintRect;
  readonly semantics: NativeCustomPaintSemantics;
  readonly fallback: NativeCustomPaintFallback;
}

/** Raw session-scoped attach, replacement, or removal request. */
export interface NativeCustomPaintMutationRequest {
  readonly session: string;
  readonly node: string;
  readonly generation: string;
  readonly transaction: string;
  readonly context: NativeCommitContext;
  readonly value: NativeCustomPaintNodeValue | null;
}

/** Immutable acknowledgement for one retained custom-paint submission. */
export interface NativeCustomPaintMutationReceipt extends NativeCommitAcknowledgement {
  readonly kind: "custom-paint-mutation";
}

export interface NativeCustomPaintUsage {
  readonly payloadBytes?: number;
  readonly payload_bytes?: number;
  readonly pathCommands?: number;
  readonly path_commands?: number;
  readonly textBytes?: number;
  readonly text_bytes?: number;
  readonly semanticBytes?: number;
  readonly semantic_bytes?: number;
}

export interface NativeCustomPaintNode {
  readonly contractId?: string;
  readonly contract_id?: string;
  readonly id: string;
  readonly revision: string;
  readonly payloadKind?: string;
  readonly payload_kind?: string;
  readonly payload: NativeCustomPaintPayload;
  readonly bounds: NativeCustomPaintRect;
  readonly clip?: NativeCustomPaintRect | null;
  readonly damage: NativeCustomPaintRect;
  readonly visibleBounds?: NativeCustomPaintRect | null;
  readonly visible_bounds?: NativeCustomPaintRect | null;
  readonly semantics: NativeCustomPaintSemantics;
  readonly fallback?: NativeCustomPaintFallback | null;
  readonly requiredCapability?: string | null;
  readonly required_capability?: string | null;
  readonly registered: boolean;
  readonly usage: NativeCustomPaintUsage;
}

export interface NativeCustomPaintRegistryHandle {
  readonly register: (registration: NativeCustomPaintRegistrationInput) => unknown;
  readonly instantiate: (request: NativeCustomPaintNodeRequest) => unknown;
  readonly node: (request: NativeCustomPaintNodeRequest) => unknown;
}

export interface NativeCustomPaintRegistryConstructor {
  new (): unknown;
}

/** Session-private custom-paint mutation adapter. */
export interface NativeCustomPaintSessionAdapter {
  readonly sessionIdentity: object;
  readonly commit: (request: NativeCustomPaintMutationRequest) => NativeCustomPaintMutationReceipt;
}

interface NativeCustomPaintRequestRecord {
  readonly request: NativeCustomPaintMutationRequest;
  readonly sessionIdentity: object;
}

const NATIVE_CUSTOM_PAINT_SESSION_ADAPTERS = new WeakMap<object, NativeCustomPaintSessionAdapter>();
const NATIVE_CUSTOM_PAINT_REQUESTS = new WeakMap<object, NativeCustomPaintRequestRecord>();

/** Bind a private custom-paint adapter to one loaded native session handle. */
export function bindNativeCustomPaintSession(
  session: object,
  adapter: NativeCustomPaintSessionAdapter,
): void {
  NATIVE_CUSTOM_PAINT_SESSION_ADAPTERS.set(session, adapter);
}

/** Read the private custom-paint adapter for one exact loaded session. */
export function nativeCustomPaintSession(
  session: unknown,
): NativeCustomPaintSessionAdapter | undefined {
  if (session === null || (typeof session !== "object" && typeof session !== "function")) {
    return undefined;
  }
  return NATIVE_CUSTOM_PAINT_SESSION_ADAPTERS.get(session);
}

/** Snapshot one request and bind it to the exact session adapter identity. */
export function bindNativeCustomPaintRequest(
  request: NativeCustomPaintMutationRequest,
  sessionIdentity: object,
): NativeCustomPaintMutationRequest {
  if (request === null || typeof request !== "object" || Array.isArray(request)) {
    throw new TypeError("the custom paint mutation request was not a plain object");
  }
  const existing = NATIVE_CUSTOM_PAINT_REQUESTS.get(request);
  if (existing !== undefined) {
    if (existing.sessionIdentity !== sessionIdentity) {
      throw new TypeError("the custom paint mutation request belongs to a different session");
    }
    return existing.request;
  }
  const { context, generation, node, session, transaction, value } = request;
  const canonical = Object.freeze({
    context: cloneNativeCommitContext(context),
    generation,
    node,
    session,
    transaction,
    value,
  });
  const record = Object.freeze({ request: canonical, sessionIdentity });
  NATIVE_CUSTOM_PAINT_REQUESTS.set(request, record);
  NATIVE_CUSTOM_PAINT_REQUESTS.set(canonical, record);
  return canonical;
}

/** Return a request only when it was snapshotted for this exact session. */
export function nativeCustomPaintRequest(
  request: NativeCustomPaintMutationRequest,
  sessionIdentity: object,
): NativeCustomPaintMutationRequest | undefined {
  if (request === null || typeof request !== "object" || Array.isArray(request)) return undefined;
  const record = NATIVE_CUSTOM_PAINT_REQUESTS.get(request);
  return record?.sessionIdentity === sessionIdentity ? record.request : undefined;
}
