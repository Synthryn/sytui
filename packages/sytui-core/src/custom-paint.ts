import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  type ContractResult,
} from "@sytui/spec";

const FREEZE = Object.freeze;
const TEXT_ENCODER = new TextEncoder();
const MAX_CUSTOM_PAINT_ID_BYTES = 128;
const MAX_CUSTOM_PAINT_TEXT_BYTES = 4_096;
const MAX_CUSTOM_PAINT_PATH_COMMANDS = 4_096;
const MAX_CUSTOM_PAINT_SEMANTIC_BYTES = 16_384;
const CUSTOM_PAINT_REGISTRY_REGISTRATIONS = new WeakMap<
  object,
  Map<string, CustomPaintRegistration>
>();
const CUSTOM_PAINT_NODES = new WeakSet<object>();

/** Stable identity for the typed custom PaintIR contract. */
export const CUSTOM_PAINT_CONTRACT_ID = "sytui.custom-paint" as const;
/** Current major/minor revision consumed by the native engine. */
export const CURRENT_CUSTOM_PAINT_REVISION = "0.1" as const;

export type CustomPaintPayloadKind = "solid" | "text" | "path";
export type CustomPaintCapability = "kitty";
export type CustomPaintSemanticRole = "graphic" | "text" | "status" | "image";

export interface CustomPaintColor {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha?: number;
}

export interface CustomPaintPoint {
  readonly x: number;
  readonly y: number;
}

export interface CustomPaintRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type CustomPaintPathCommand =
  | Readonly<{ readonly kind: "move-to"; readonly point: CustomPaintPoint }>
  | Readonly<{ readonly kind: "line-to"; readonly point: CustomPaintPoint }>
  | Readonly<{
      readonly kind: "quad-to";
      readonly control: CustomPaintPoint;
      readonly to: CustomPaintPoint;
    }>
  | Readonly<{
      readonly kind: "cubic-to";
      readonly controlA: CustomPaintPoint;
      readonly controlB: CustomPaintPoint;
      readonly to: CustomPaintPoint;
    }>
  | Readonly<{ readonly kind: "close" }>;

export type CustomPaintPayload =
  | Readonly<{ readonly kind: "solid"; readonly color: CustomPaintColor }>
  | Readonly<{ readonly kind: "text"; readonly text: string }>
  | Readonly<{
      readonly kind: "path";
      readonly commands: readonly CustomPaintPathCommand[];
      readonly fill: CustomPaintColor;
    }>;

export type CustomPaintCellFallback =
  | Readonly<{ readonly kind: "solid"; readonly color: CustomPaintColor }>
  | Readonly<{
      readonly kind: "text";
      readonly text: string;
      readonly foreground: CustomPaintColor;
      readonly background: CustomPaintColor;
    }>;

export type CustomPaintFallback =
  | Readonly<{ readonly kind: "cell"; readonly cell: CustomPaintCellFallback }>
  | Readonly<{ readonly kind: "unsupported"; readonly capability: CustomPaintCapability }>;

export interface CustomPaintSemantics {
  readonly role: CustomPaintSemanticRole;
  readonly label: string;
  readonly value?: string;
  readonly description?: string;
}

export interface CustomPaintRegistrationInput {
  readonly id: string;
  readonly revision: string;
  readonly payload: CustomPaintPayloadKind;
  readonly fallback?: CustomPaintFallback;
}

export interface CustomPaintRegistration {
  readonly contractId: typeof CUSTOM_PAINT_CONTRACT_ID;
  readonly id: string;
  readonly revision: string;
  readonly payload: CustomPaintPayloadKind;
  readonly fallback: CustomPaintFallback;
}

export interface CustomPaintNodeInput {
  readonly id: string;
  readonly revision: string;
  readonly payload: CustomPaintPayload;
  readonly bounds: CustomPaintRect;
  readonly clip?: CustomPaintRect | null;
  readonly damage: CustomPaintRect;
  readonly semantics: CustomPaintSemantics;
}

export interface CustomPaintUsage {
  readonly payloadBytes: number;
  readonly pathCommands: number;
  readonly textBytes: number;
  readonly semanticBytes: number;
}

export interface CustomPaintNode {
  readonly kind: "custom-paint";
  readonly contractId: typeof CUSTOM_PAINT_CONTRACT_ID;
  readonly id: string;
  readonly revision: string;
  readonly payloadKind: CustomPaintPayloadKind;
  readonly payload: CustomPaintPayload;
  readonly bounds: CustomPaintRect;
  readonly clip: CustomPaintRect | null;
  readonly damage: CustomPaintRect;
  readonly visibleBounds: CustomPaintRect | null;
  readonly semantics: CustomPaintSemantics;
  readonly fallback: CustomPaintFallback;
  readonly requiredCapability: CustomPaintCapability | null;
  readonly registered: true;
  readonly usage: CustomPaintUsage;
}

/** Native operations are intentionally narrow and carry only typed records. */
export interface CustomPaintNativeRegistryAdapter {
  readonly register: (registration: CustomPaintRegistrationInput) => unknown;
  readonly instantiate: (request: CustomPaintNodeInput) => unknown;
  readonly node: (request: CustomPaintNodeInput) => unknown;
}

export interface CustomPaintRegistry {
  /** Return the current schema for an identity when the registry supports lookup. */
  readonly registration?: (id: string) => CustomPaintRegistration | undefined;
  readonly register: (
    registration: CustomPaintRegistrationInput,
  ) => ContractResult<CustomPaintRegistration>;
  readonly instantiate: (request: CustomPaintNodeInput) => ContractResult<CustomPaintNode>;
  readonly node: (request: CustomPaintNodeInput) => ContractResult<CustomPaintNode>;
}

/**
 * Adapt a native registry into the public typed facade. Validation of identity,
 * revision, payload, geometry, fallback, semantics, and limits stays in Rust.
 */
export function createCustomPaintRegistry(
  adapter: CustomPaintNativeRegistryAdapter,
): CustomPaintRegistry {
  const operation = <Value>(run: () => unknown, normalize: (value: unknown) => Value) => {
    try {
      return contractSuccess(normalize(run()));
    } catch (cause: unknown) {
      return customPaintFailure(cause);
    }
  };
  const nodeOperation = (
    run: (request: CustomPaintNodeInput) => unknown,
    request: CustomPaintNodeInput,
    registration: CustomPaintRegistration | undefined,
  ): ContractResult<CustomPaintNode> => {
    try {
      const nativeRequest = nativeNodeInput(request);
      return contractSuccess(
        nativeNode(run(nativeRequest), "custom paint node", nativeRequest, registration),
      );
    } catch (cause: unknown) {
      return customPaintFailure(cause);
    }
  };
  const registrations = new Map<string, CustomPaintRegistration>();
  const registry = FREEZE({
    instantiate: (request: CustomPaintNodeInput): ContractResult<CustomPaintNode> =>
      nodeOperation(adapter.instantiate, request, registrations.get(request.id)),
    node: (request: CustomPaintNodeInput): ContractResult<CustomPaintNode> =>
      nodeOperation(adapter.node, request, registrations.get(request.id)),
    registration: (id: string): CustomPaintRegistration | undefined => registrations.get(id),
    register: (
      registration: CustomPaintRegistrationInput,
    ): ContractResult<CustomPaintRegistration> => {
      const result = operation(
        () => {
          const input = nativeRegistrationInput(registration);
          return adapter.register(input);
        },
        (value) => nativeRegistration(value, registration),
      );
      if (result.ok) registrations.set(result.value.id, result.value);
      return result;
    },
  });
  CUSTOM_PAINT_REGISTRY_REGISTRATIONS.set(registry, registrations);
  return registry;
}

export const createCustomPaintRegistryExtension = createCustomPaintRegistry;

export function customPaintRegistrationFor(
  registry: object,
  id: string,
): CustomPaintRegistration | undefined {
  return CUSTOM_PAINT_REGISTRY_REGISTRATIONS.get(registry)?.get(id);
}

function nativeRegistrationInput(
  registration: CustomPaintRegistrationInput,
): CustomPaintRegistrationInput {
  preflightRegistrationInput(registration);
  return FREEZE({
    ...(registration.fallback === undefined
      ? {}
      : { fallback: nativeFallback(registration.fallback) }),
    id: registration.id,
    payload: registration.payload,
    revision: registration.revision,
  });
}

function nativeNodeInput(request: CustomPaintNodeInput): CustomPaintNodeInput {
  preflightNodeInput(request);
  return FREEZE({
    bounds: nativeRect(request.bounds),
    damage: nativeRect(request.damage),
    id: request.id,
    payload: nativePayload(request.payload),
    revision: request.revision,
    semantics: nativeSemantics(request.semantics),
    ...(request.clip === undefined || request.clip === null
      ? {}
      : { clip: nativeRect(request.clip) }),
  });
}

function nativePayload(payload: CustomPaintPayload): CustomPaintPayload {
  switch (payload.kind) {
    case "solid":
      return FREEZE({ color: nativeColor(payload.color), kind: "solid" });
    case "text":
      return FREEZE({ kind: "text", text: payload.text });
    case "path":
      return FREEZE({
        commands: FREEZE(payload.commands.map(nativePathCommand)),
        fill: nativeColor(payload.fill),
        kind: "path",
      });
    default:
      throw new TypeError("custom paint payload kind was unsupported");
  }
}

function nativePathCommand(command: CustomPaintPathCommand): CustomPaintPathCommand {
  switch (command.kind) {
    case "move-to":
    case "line-to":
      return FREEZE({ kind: command.kind, point: nativePoint(command.point) });
    case "quad-to":
      return FREEZE({
        control: nativePoint(command.control),
        kind: "quad-to",
        to: nativePoint(command.to),
      });
    case "cubic-to":
      return FREEZE({
        controlA: nativePoint(command.controlA),
        controlB: nativePoint(command.controlB),
        kind: "cubic-to",
        to: nativePoint(command.to),
      });
    case "close":
      return FREEZE({ kind: "close" });
    default:
      throw new TypeError("custom paint path command kind was unsupported");
  }
}

function preflightRegistrationInput(registration: CustomPaintRegistrationInput): void {
  preflightText(registration.id, MAX_CUSTOM_PAINT_ID_BYTES, "custom paint identity");
  preflightText(registration.revision, MAX_CUSTOM_PAINT_ID_BYTES, "custom paint revision");
  preflightText(registration.payload, MAX_CUSTOM_PAINT_ID_BYTES, "custom paint payload kind");
  if (registration.fallback !== undefined) preflightFallback(registration.fallback);
}

function preflightNodeInput(request: CustomPaintNodeInput): void {
  preflightText(request.id, MAX_CUSTOM_PAINT_ID_BYTES, "custom paint identity");
  preflightText(request.revision, MAX_CUSTOM_PAINT_ID_BYTES, "custom paint revision");
  preflightPayload(request.payload);
  preflightRect(request.bounds);
  if (request.clip !== undefined && request.clip !== null) preflightRect(request.clip);
  preflightRect(request.damage);
  preflightSemantics(request.semantics);
}

function preflightPayload(payload: CustomPaintPayload): void {
  if (payload.kind === "solid") {
    preflightColor(payload.color);
  } else if (payload.kind === "text") {
    preflightText(payload.text, MAX_CUSTOM_PAINT_TEXT_BYTES, "custom paint payload text");
  } else if (payload.kind === "path") {
    preflightColor(payload.fill);
    if (!isPathCommandArray(payload.commands)) {
      throw new TypeError("custom paint path commands were not an array");
    }
    if (payload.commands.length > MAX_CUSTOM_PAINT_PATH_COMMANDS) {
      throw resourceLimit(
        "custom paint path commands",
        payload.commands.length,
        MAX_CUSTOM_PAINT_PATH_COMMANDS,
      );
    }
    for (const command of payload.commands) preflightPathCommand(command);
  } else {
    throw new TypeError("custom paint payload kind was unsupported");
  }
}

function isPathCommandArray(value: unknown): value is readonly CustomPaintPathCommand[] {
  return Array.isArray(value);
}

function preflightPathCommand(command: CustomPaintPathCommand): void {
  if (command.kind === "move-to" || command.kind === "line-to") {
    preflightPoint(command.point);
  } else if (command.kind === "quad-to") {
    preflightPoint(command.control);
    preflightPoint(command.to);
  } else if (command.kind === "cubic-to") {
    preflightPoint(command.controlA);
    preflightPoint(command.controlB);
    preflightPoint(command.to);
  } else if (command.kind !== "close") {
    throw new TypeError("custom paint path command kind was unsupported");
  }
}

function preflightFallback(fallback: CustomPaintFallback): void {
  if (fallback.kind === "cell") {
    preflightCellFallback(fallback.cell);
  } else if (fallback.kind !== "unsupported") {
    throw new TypeError("custom paint fallback kind was unsupported");
  }
}

function preflightCellFallback(fallback: CustomPaintCellFallback): void {
  if (fallback.kind === "solid") {
    preflightColor(fallback.color);
  } else if (fallback.kind === "text") {
    preflightText(fallback.text, MAX_CUSTOM_PAINT_TEXT_BYTES, "custom paint fallback text");
    preflightColor(fallback.foreground);
    preflightColor(fallback.background);
  } else {
    throw new TypeError("custom paint cell fallback kind was unsupported");
  }
}

function preflightSemantics(semantics: CustomPaintSemantics): void {
  preflightText(semantics.role, MAX_CUSTOM_PAINT_ID_BYTES, "custom paint semantic role");
  let bytes = preflightText(
    semantics.label,
    MAX_CUSTOM_PAINT_TEXT_BYTES,
    "custom paint semantic label",
  );
  for (const [label, value] of [
    ["custom paint semantic value", semantics.value],
    ["custom paint semantic description", semantics.description],
  ] as const) {
    if (value !== undefined) {
      bytes += preflightText(value, MAX_CUSTOM_PAINT_TEXT_BYTES, label);
      if (bytes > MAX_CUSTOM_PAINT_SEMANTIC_BYTES) {
        throw resourceLimit(
          "custom paint semantic metadata",
          bytes,
          MAX_CUSTOM_PAINT_SEMANTIC_BYTES,
        );
      }
    }
  }
}

function preflightColor(color: CustomPaintColor): void {
  for (const value of [color.red, color.green, color.blue, color.alpha ?? 255]) {
    if (!Number.isSafeInteger(value)) throw new TypeError("custom paint color channel was invalid");
  }
}

function preflightPoint(point: CustomPaintPoint): void {
  if (!Number.isSafeInteger(point.x) || !Number.isSafeInteger(point.y)) {
    throw new TypeError("custom paint point was invalid");
  }
}

function preflightRect(rect: CustomPaintRect): void {
  if (
    !Number.isSafeInteger(rect.x) ||
    !Number.isSafeInteger(rect.y) ||
    !Number.isSafeInteger(rect.width) ||
    !Number.isSafeInteger(rect.height)
  ) {
    throw new TypeError("custom paint rectangle was invalid");
  }
}

function preflightText(value: string, maximum: number, label: string): number {
  if (typeof value !== "string") throw new TypeError(`${label} was not a string`);
  const result = TEXT_ENCODER.encodeInto(value, new Uint8Array(maximum + 1));
  if (result.read !== value.length || result.written > maximum) {
    throw resourceLimit(label, result.written, maximum);
  }
  return result.written;
}

function resourceLimit(label: string, value: number, maximum: number): RangeError {
  return new RangeError(`${label} ${value} exceeds maximum ${maximum}`);
}

function nativeFallback(fallback: CustomPaintFallback): CustomPaintFallback {
  return fallback.kind === "cell"
    ? FREEZE({ cell: nativeCellFallback(fallback.cell), kind: "cell" })
    : FREEZE({ capability: fallback.capability, kind: "unsupported" });
}

function nativeCellFallback(fallback: CustomPaintCellFallback): CustomPaintCellFallback {
  return fallback.kind === "solid"
    ? FREEZE({ color: nativeColor(fallback.color), kind: "solid" })
    : FREEZE({
        background: nativeColor(fallback.background),
        foreground: nativeColor(fallback.foreground),
        kind: "text",
        text: fallback.text,
      });
}

function nativeSemantics(semantics: CustomPaintSemantics): CustomPaintSemantics {
  return FREEZE({
    ...(semantics.description === undefined ? {} : { description: semantics.description }),
    label: semantics.label,
    role: semantics.role,
    ...(semantics.value === undefined ? {} : { value: semantics.value }),
  });
}

function nativeColor(color: CustomPaintColor): CustomPaintColor {
  return FREEZE({
    alpha: color.alpha ?? 255,
    blue: color.blue,
    green: color.green,
    red: color.red,
  });
}

function nativePoint(point: CustomPaintPoint): CustomPaintPoint {
  return FREEZE({ x: point.x, y: point.y });
}

function nativeRect(rect: CustomPaintRect): CustomPaintRect {
  return FREEZE({ height: rect.height, width: rect.width, x: rect.x, y: rect.y });
}

function nativeRegistration(
  value: unknown,
  expected?: CustomPaintRegistrationInput,
): CustomPaintRegistration {
  const source = record(value, "native custom paint registration");
  const contractId = stringField(source, "contractId", "contract_id");
  const fallback = fallbackField(sourceValue(source, "fallback"));
  const id = stringField(source, "id");
  const payload = payloadKindField(stringField(source, "payload"));
  const revision = stringField(source, "revision");
  if (contractId !== CUSTOM_PAINT_CONTRACT_ID || fallback === null) {
    throw new TypeError("native custom paint registration was not canonical");
  }
  if (
    expected !== undefined &&
    (id !== expected.id ||
      revision !== expected.revision ||
      payload !== expected.payload ||
      !sameValue(
        fallback,
        expected.fallback === undefined ? null : nativeFallback(expected.fallback),
      ))
  ) {
    throw new TypeError("native custom paint registration disagreed with its request");
  }
  return FREEZE({
    contractId: CUSTOM_PAINT_CONTRACT_ID,
    fallback,
    id,
    payload,
    revision,
  });
}

function nativeNode(
  value: unknown,
  label: string,
  expected?: CustomPaintNodeInput,
  registration?: CustomPaintRegistration,
): CustomPaintNode {
  const source = record(value, label);
  const contractId = stringField(source, "contractId", "contract_id");
  const fallback = fallbackField(sourceValue(source, "fallback"));
  if (contractId !== CUSTOM_PAINT_CONTRACT_ID || fallback === null) {
    throw new TypeError("native custom paint node was not canonical");
  }
  const registered = sourceValue(source, "registered");
  if (registered !== true) throw new TypeError("native custom paint node was not registered");
  const payload = payloadField(sourceValue(source, "payload"));
  const payloadKind = payloadKindField(stringField(source, "payloadKind", "payload_kind"));
  const id = stringField(source, "id");
  const revision = stringField(source, "revision");
  const bounds = rectField(source, "bounds");
  const clip = nullableRectField(sourceValue(source, "clip"), "clip");
  const damage = rectField(source, "damage");
  const semantics = semanticsField(sourceValue(source, "semantics"));
  if (payload.kind !== payloadKind)
    throw new TypeError("native custom paint payload kind disagreed");
  if (
    expected !== undefined &&
    (id !== expected.id ||
      revision !== expected.revision ||
      !sameValue(payload, expected.payload) ||
      !sameValue(bounds, expected.bounds) ||
      !sameValue(clip, expected.clip ?? null) ||
      !sameValue(damage, expected.damage) ||
      !sameValue(semantics, expected.semantics) ||
      (registration !== undefined && !sameValue(fallback, registration.fallback)))
  ) {
    throw new TypeError("native custom paint node disagreed with its request");
  }
  const node = FREEZE({
    bounds,
    clip,
    contractId: CUSTOM_PAINT_CONTRACT_ID,
    damage: rectField(source, "damage"),
    fallback,
    id,
    kind: "custom-paint",
    payload,
    payloadKind,
    registered: true,
    requiredCapability: nullableCapability(
      sourceValue(source, "requiredCapability", "required_capability"),
    ),
    revision,
    semantics,
    usage: usageField(sourceValue(source, "usage")),
    visibleBounds: nullableRectField(
      sourceValue(source, "visibleBounds", "visible_bounds"),
      "visibleBounds",
    ),
  });
  CUSTOM_PAINT_NODES.add(node);
  return node;
}

/** Return true only for nodes issued by a core custom PaintIR registry. */
export function isRegisteredCustomPaintNode(value: unknown): value is CustomPaintNode {
  return value !== null && typeof value === "object" && CUSTOM_PAINT_NODES.has(value);
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

type NativeRecord = Readonly<Record<string, unknown>>;

function record(value: unknown, label: string): NativeRecord {
  if (!isNativeRecord(value)) throw new TypeError(`${label} was not a plain object`);
  return value;
}

function isNativeRecord(value: unknown): value is NativeRecord {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Reflect.getPrototypeOf(value) !== Object.prototype && Reflect.getPrototypeOf(value) !== null)
  ) {
    return false;
  }
  return true;
}

function sourceValue(source: NativeRecord, key: string, alternate?: string): unknown {
  const value = ownValue(source, key);
  return value === undefined && alternate !== undefined ? ownValue(source, alternate) : value;
}

function ownValue(source: NativeRecord, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(source, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) throw new TypeError(`native custom paint ${key} was an accessor`);
  return descriptor.value;
}

function stringField(source: NativeRecord, key: string, alternate?: string): string {
  const value = sourceValue(source, key, alternate);
  if (typeof value !== "string") throw new TypeError(`native custom paint ${key} was not a string`);
  return value;
}

function payloadKindField(value: string): CustomPaintPayloadKind {
  if (value === "solid" || value === "text" || value === "path") return value;
  throw new TypeError("native custom paint payload kind was unsupported");
}

function payloadField(value: unknown): CustomPaintPayload {
  const source = record(value, "native custom paint payload");
  const kind = payloadKindField(stringField(source, "kind"));
  if (kind === "solid") return FREEZE({ color: colorField(sourceValue(source, "color")), kind });
  if (kind === "text") return FREEZE({ kind, text: stringField(source, "text") });
  const commands = sourceValue(source, "commands");
  const entries = nativeArray(commands, "native custom paint path commands");
  return FREEZE({
    commands: FREEZE(entries.map(pathCommandField)),
    fill: colorField(sourceValue(source, "fill")),
    kind,
  });
}

function nativeArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} were invalid`);
  const length = Object.getOwnPropertyDescriptor(value, "length");
  if (length === undefined || !("value" in length) || typeof length.value !== "number") {
    throw new TypeError(`${label} length was invalid`);
  }
  if (!Number.isSafeInteger(length.value) || length.value < 0) {
    throw new TypeError(`${label} length was unsafe`);
  }
  const entries: unknown[] = [];
  for (let index = 0; index < length.value; index += 1) {
    const entry = Object.getOwnPropertyDescriptor(value, String(index));
    if (entry === undefined || !("value" in entry)) throw new TypeError(`${label} were sparse`);
    entries.push(entry.value);
  }
  return entries;
}

function pathCommandField(value: unknown): CustomPaintPathCommand {
  const source = record(value, "native custom paint path command");
  const kind = stringField(source, "kind");
  if (kind === "move-to" || kind === "line-to") {
    return FREEZE({ kind, point: pointField(sourceValue(source, "point")) });
  }
  if (kind === "quad-to") {
    return FREEZE({
      control: pointField(sourceValue(source, "control")),
      kind,
      to: pointField(sourceValue(source, "to")),
    });
  }
  if (kind === "cubic-to") {
    return FREEZE({
      controlA: pointField(sourceValue(source, "controlA", "control_a")),
      controlB: pointField(sourceValue(source, "controlB", "control_b")),
      kind,
      to: pointField(sourceValue(source, "to")),
    });
  }
  if (kind === "close") return FREEZE({ kind });
  throw new TypeError("native custom paint path command was unsupported");
}

function fallbackField(
  sourceValueInput: unknown,
  label = "native custom paint fallback",
): CustomPaintFallback | null {
  if (sourceValueInput === undefined || sourceValueInput === null) return null;
  const source = record(sourceValueInput, label);
  const kind = stringField(source, "kind");
  if (kind === "cell") {
    const cell = record(sourceValue(source, "cell"), "native custom paint cell fallback");
    const cellKind = stringField(cell, "kind");
    if (cellKind === "solid") {
      return FREEZE({
        cell: FREEZE({ color: colorField(sourceValue(cell, "color")), kind: "solid" }),
        kind,
      });
    }
    if (cellKind === "text") {
      return FREEZE({
        cell: FREEZE({
          background: colorField(sourceValue(cell, "background")),
          foreground: colorField(sourceValue(cell, "foreground")),
          kind: "text",
          text: stringField(cell, "text"),
        }),
        kind,
      });
    }
    throw new TypeError("native custom paint cell fallback was unsupported");
  }
  if (kind === "unsupported") {
    const capability = sourceValue(source, "capability");
    if (capability !== "kitty")
      throw new TypeError("native custom paint capability was unsupported");
    return FREEZE({ capability, kind });
  }
  throw new TypeError("native custom paint fallback was unsupported");
}

function colorField(value: unknown): CustomPaintColor {
  const source = record(value, "native custom paint color");
  return FREEZE({
    alpha: optionalNumber(sourceValue(source, "alpha")) ?? 255,
    blue: numberField(source, "blue"),
    green: numberField(source, "green"),
    red: numberField(source, "red"),
  });
}

function pointField(value: unknown): CustomPaintPoint {
  const source = record(value, "native custom paint point");
  return FREEZE({ x: numberField(source, "x"), y: numberField(source, "y") });
}

function rectField(source: NativeRecord, key: string): CustomPaintRect {
  return rectValue(sourceValue(source, key), `native custom paint ${key}`);
}

function nullableRectField(value: unknown, label: string): CustomPaintRect | null {
  return value === undefined || value === null
    ? null
    : rectValue(value, `native custom paint ${label}`);
}

function rectValue(value: unknown, label: string): CustomPaintRect {
  const source = record(value, label);
  return FREEZE({
    height: numberField(source, "height"),
    width: numberField(source, "width"),
    x: numberField(source, "x"),
    y: numberField(source, "y"),
  });
}

function semanticsField(value: unknown): CustomPaintSemantics {
  const source = record(value, "native custom paint semantics");
  const role = stringField(source, "role");
  if (role !== "graphic" && role !== "text" && role !== "status" && role !== "image") {
    throw new TypeError("native custom paint semantic role was unsupported");
  }
  return FREEZE({
    ...(optionalString(sourceValue(source, "description")) === undefined
      ? {}
      : { description: optionalString(sourceValue(source, "description")) }),
    label: stringField(source, "label"),
    role,
    ...(optionalString(sourceValue(source, "value")) === undefined
      ? {}
      : { value: optionalString(sourceValue(source, "value")) }),
  });
}

function usageField(value: unknown): CustomPaintUsage {
  const source = record(value, "native custom paint usage");
  return FREEZE({
    payloadBytes: numberField(source, "payloadBytes", "payload_bytes"),
    pathCommands: numberField(source, "pathCommands", "path_commands"),
    semanticBytes: numberField(source, "semanticBytes", "semantic_bytes"),
    textBytes: numberField(source, "textBytes", "text_bytes"),
  });
}

function nullableCapability(value: unknown): CustomPaintCapability | null {
  if (value === undefined || value === null) return null;
  if (value !== "kitty") throw new TypeError("native custom paint capability was unsupported");
  return value;
}

function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string")
    throw new TypeError("native custom paint optional text was invalid");
  return value;
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  return numberValue(value, "native custom paint color alpha");
}

function numberField(source: NativeRecord, key: string, alternate?: string): number {
  return numberValue(sourceValue(source, key, alternate), `native custom paint ${key}`);
}

function numberValue(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new TypeError(`${label} was not a safe integer`);
  }
  return value;
}

function customPaintFailure(cause: unknown): ContractResult<never> {
  const limit = cause instanceof Error && /limit|maximum|exceed/iu.test(cause.message);
  return contractFailure({
    class: limit ? "resource-limit" : "invalid-input",
    code: limit ? "SYTUI_BOUNDARY_LIMIT_EXCEEDED" : "SYTUI_BOUNDARY_MALFORMED_VALUE",
    context: contractErrorContext({
      contractId: CUSTOM_PAINT_CONTRACT_ID,
      contractRevision: CURRENT_CUSTOM_PAINT_REVISION,
    }),
    expected: ["a typed custom PaintIR registration or node accepted by the native engine"],
    operation: "boundary.parse",
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: limit
      ? "reduce custom paint payload, metadata, or collection size and retry"
      : "repair the typed custom paint declaration and retry",
  });
}
