import type {
  NativeInputAdmission,
  NativeInputDrain,
  NativeInputRecord,
  NativeInputTarget,
  NativeHitTestReceipt,
  NativeInputFeedAcknowledgement,
} from "./native-public-types.ts";
import type {
  InputControlEvent,
  InputKeyEvent,
  InputModifier,
  InputMouseEvent,
  InputParserErrorEvent,
  InputParserEvent,
  InputReplyEvent,
  InputResizeEvent,
  InputTextEvent,
} from "./input-parser-types.ts";
import { isNativeUint8Array } from "./native-safe.ts";
import { attachNativeRecordHitTest, nativeInputOffset } from "./native-input-private.ts";

type NativeArtifactInvalid = (message: string, artifactPath: string) => Error;

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function nativeBytes(
  value: unknown,
  operation: string,
  artifactPath: string,
  invalid: NativeArtifactInvalid,
): Uint8Array {
  if (!isNativeUint8Array(value)) {
    throw invalid(`the artifact returned a non-byte result for ${operation}`, artifactPath);
  }
  return new Uint8Array(value);
}

function nativeInputAdmission(
  value: unknown,
  artifactPath: string,
  invalid: NativeArtifactInvalid,
): NativeInputAdmission {
  if (!isRecord(value)) {
    throw invalid("the artifact returned an invalid input admission witness", artifactPath);
  }
  const sequence = value.sequence;
  const rawAdmissionId = value.admission_id ?? value.admissionId;
  const admissionId = rawAdmissionId === "" ? undefined : rawAdmissionId;
  const transaction = value.transaction;
  const sceneRevision = value.scene_revision ?? value.sceneRevision;
  const rootEpoch = value.root_epoch ?? value.rootEpoch;
  if (
    typeof sequence !== "string" ||
    (admissionId !== undefined && typeof admissionId !== "string") ||
    typeof transaction !== "string" ||
    typeof sceneRevision !== "string" ||
    typeof rootEpoch !== "string"
  ) {
    throw invalid("the artifact returned malformed input admission witness fields", artifactPath);
  }
  return Object.freeze({
    sequence,
    ...(admissionId === undefined ? {} : { admissionId }),
    transaction,
    sceneRevision,
    rootEpoch,
  });
}

function requireAdmissionId(
  admission: NativeInputAdmission,
  artifactPath: string,
  invalid: NativeArtifactInvalid,
): NativeInputAdmission {
  if (admission.admissionId === undefined || admission.admissionId.length === 0) {
    throw invalid(
      "the artifact returned an input admission without an admission identifier",
      artifactPath,
    );
  }
  return admission;
}

export function nativeInputFeedAcknowledgement(
  value: unknown,
  artifactPath: string,
  invalid: NativeArtifactInvalid,
): NativeInputFeedAcknowledgement {
  if (!isRecord(value)) {
    throw invalid("the artifact returned an invalid input feed acknowledgement", artifactPath);
  }
  const count = value.count;
  const rawAdmissionId = value.admission_id ?? value.admissionId;
  const admissionId = rawAdmissionId === "" ? null : rawAdmissionId;
  if (
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    (admissionId !== null && admissionId !== undefined && typeof admissionId !== "string")
  ) {
    throw invalid(
      "the artifact returned malformed input feed acknowledgement fields",
      artifactPath,
    );
  }
  const normalizedAdmission = Object.freeze({
    count,
    admissionId: admissionId === undefined ? null : admissionId,
  });
  if (normalizedAdmission.count > 0 && normalizedAdmission.admissionId === null) {
    throw invalid(
      "the artifact returned an input feed acknowledgement without an admission identifier",
      artifactPath,
    );
  }
  return normalizedAdmission;
}

export function nativeInputDrain(
  value: unknown,
  artifactPath: string,
  invalid: NativeArtifactInvalid,
): NativeInputDrain {
  if (!isRecord(value) || !Array.isArray(value.admissions)) {
    throw invalid("the artifact returned an invalid input drain result", artifactPath);
  }
  const rawEvents = value.events;
  if (rawEvents !== undefined && !Array.isArray(rawEvents)) {
    throw invalid("the artifact returned invalid native parser records", artifactPath);
  }
  const admissions = Object.freeze(
    value.admissions.map((admission: unknown) =>
      requireAdmissionId(
        nativeInputAdmission(admission, artifactPath, invalid),
        artifactPath,
        invalid,
      ),
    ),
  );
  if (rawEvents !== undefined && admissions.length !== rawEvents.length) {
    throw invalid("the artifact returned an incomplete input admission witness set", artifactPath);
  }
  return Object.freeze({
    bytes: nativeBytes(value.bytes, "input event drain", artifactPath, invalid),
    admissions,
    ...(rawEvents === undefined
      ? {}
      : {
          events: Object.freeze(
            rawEvents.map((event: unknown) => nativeInputRecord(event, artifactPath, invalid)),
          ),
        }),
  });
}

export type NativeInputInvalid = (message: string, artifactPath: string) => Error;

function requiredString(
  value: Readonly<Record<string, unknown>>,
  name: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): string {
  const candidate = value[name];
  if (typeof candidate !== "string")
    throw invalid(`the artifact returned a native parser record without ${name}`, artifactPath);
  return candidate;
}

function optionalString(
  value: Readonly<Record<string, unknown>>,
  name: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): string | undefined {
  const candidate = value[name];
  if (candidate === undefined || candidate === null) return undefined;
  if (typeof candidate !== "string")
    throw invalid(
      `the artifact returned a native parser record with invalid ${name}`,
      artifactPath,
    );
  return candidate;
}

function requiredBoolean(
  value: Readonly<Record<string, unknown>>,
  name: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): boolean {
  const candidate = value[name];
  if (typeof candidate !== "boolean")
    throw invalid(`the artifact returned a native parser record without ${name}`, artifactPath);
  return candidate;
}

export function requiredNumber(
  value: Readonly<Record<string, unknown>>,
  name: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): number {
  const candidate = value[name];
  if (typeof candidate !== "number" || !Number.isSafeInteger(candidate))
    throw invalid(
      `the artifact returned a native parser record without valid ${name}`,
      artifactPath,
    );
  return candidate;
}

function signedDelta(
  value: unknown,
  name: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): -1 | 0 | 1 {
  const delta = requiredNumber({ [name]: value }, name, artifactPath, invalid);
  if (delta !== -1 && delta !== 0 && delta !== 1)
    throw invalid(`the artifact returned an out-of-range native parser ${name}`, artifactPath);
  return delta;
}

function optionalSignedDelta(
  value: unknown,
  name: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): -1 | 0 | 1 | undefined {
  if (value === undefined || value === null) return undefined;
  return signedDelta(value, name, artifactPath, invalid);
}

function stringArray(
  value: unknown,
  name: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): readonly string[] {
  if (!Array.isArray(value))
    throw invalid(
      `the artifact returned a native parser record with invalid ${name}`,
      artifactPath,
    );
  const values: string[] = [];
  for (const item of value) {
    if (typeof item !== "string")
      throw invalid(
        `the artifact returned a native parser record with invalid ${name}`,
        artifactPath,
      );
    values.push(item);
  }
  return Object.freeze(values);
}

function inputModifier(value: string): InputModifier | undefined {
  switch (value) {
    case "shift":
    case "alt":
    case "ctrl":
    case "meta":
    case "super":
    case "hyper":
      return value;
    default:
      return undefined;
  }
}

function modifiers(
  value: unknown,
  artifactPath: string,
  invalid: NativeInputInvalid,
): readonly InputModifier[] {
  const values = stringArray(value, "modifiers", artifactPath, invalid);
  const unique: InputModifier[] = [];
  for (const modifierValue of values) {
    const modifier = inputModifier(modifierValue);
    if (modifier === undefined)
      throw invalid("the artifact returned an unknown native key modifier", artifactPath);
    if (!unique.includes(modifier)) unique.push(modifier);
  }
  return Object.freeze(unique);
}

function enumValue<Value extends string>(
  value: string | undefined,
  allowed: readonly Value[],
  name: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): Value {
  if (value === undefined)
    throw invalid(`the artifact returned an invalid native parser ${name}`, artifactPath);
  const match = allowed.find((candidate) => candidate === value);
  if (match === undefined)
    throw invalid(`the artifact returned an invalid native parser ${name}`, artifactPath);
  return match;
}

export function optionalTarget(
  value: unknown,
  artifactPath: string,
  invalid: NativeInputInvalid,
): NativeInputTarget | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value))
    throw invalid("the artifact returned an invalid native input target", artifactPath);
  return Object.freeze({
    session: requiredString(value, "session", artifactPath, invalid),
    node: requiredString(value, "node", artifactPath, invalid),
    generation: requiredString(value, "generation", artifactPath, invalid),
  });
}

function hitTestTarget(
  value: unknown,
  label: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): Readonly<{ readonly session: bigint; readonly node: bigint; readonly generation: bigint }> {
  const target = optionalTarget(value, artifactPath, invalid);
  if (target === null)
    throw invalid(`the artifact returned a native hit receipt without ${label}`, artifactPath);
  const parse = (candidate: string, field: string): bigint => {
    if (!/^[1-9][0-9]*$/u.test(candidate))
      throw invalid(`the artifact returned an invalid native hit ${label} ${field}`, artifactPath);
    try {
      return BigInt(candidate);
    } catch {
      throw invalid(`the artifact returned an invalid native hit ${label} ${field}`, artifactPath);
    }
  };
  return {
    session: parse(target.session, "session"),
    node: parse(target.node, "node"),
    generation: parse(target.generation, "generation"),
  };
}

export function canonicalUint64(
  value: string,
  label: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
  subject = "native hit",
): string {
  const invalidValue = `the artifact returned an invalid ${subject} ${label}`;
  const outOfRange = `the artifact returned an out-of-range ${subject} ${label}`;
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) throw invalid(invalidValue, artifactPath);
  let parsed: bigint;
  try {
    parsed = BigInt(value);
  } catch {
    throw invalid(invalidValue, artifactPath);
  }
  if (parsed > (1n << 64n) - 1n) throw invalid(outOfRange, artifactPath);
  return parsed.toString(10);
}

export function nativeHitTestReceipt(
  value: unknown,
  artifactPath: string,
  invalid: NativeInputInvalid,
): NativeHitTestReceipt | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value))
    throw invalid("the artifact returned an invalid native hit receipt", artifactPath);
  const target = optionalTarget(value.target, artifactPath, invalid);
  const owner = optionalTarget(value.owner, artifactPath, invalid);
  if (target === null || owner === null)
    throw invalid("the artifact returned an incomplete native hit receipt", artifactPath);
  const requiredAlias = (snake: string, camel: string): string => {
    const candidate = value[snake] ?? value[camel];
    if (typeof candidate !== "string")
      throw invalid(`the artifact returned an invalid native hit ${camel}`, artifactPath);
    return candidate;
  };
  const sequence = canonicalUint64(
    requiredAlias("sequence", "sequence"),
    "sequence",
    artifactPath,
    invalid,
  );
  const rawAdmission = value.admission_id ?? value.admissionId;
  const admissionId =
    rawAdmission === null || rawAdmission === undefined
      ? null
      : typeof rawAdmission === "string"
        ? canonicalUint64(rawAdmission, "admission id", artifactPath, invalid)
        : (() => {
            throw invalid("the artifact returned an invalid native hit admission id", artifactPath);
          })();
  const transaction = canonicalUint64(
    requiredAlias("transaction", "transaction"),
    "transaction",
    artifactPath,
    invalid,
  );
  const sessionGeneration = canonicalUint64(
    requiredAlias("session_generation", "sessionGeneration"),
    "session generation",
    artifactPath,
    invalid,
  );
  const sceneRevision = canonicalUint64(
    requiredAlias("scene_revision", "sceneRevision"),
    "scene revision",
    artifactPath,
    invalid,
  );
  const rootEpoch = canonicalUint64(
    requiredAlias("root_epoch", "rootEpoch"),
    "root epoch",
    artifactPath,
    invalid,
  );
  const pointerId = canonicalUint64(
    requiredAlias("pointer_id", "pointerId"),
    "pointer id",
    artifactPath,
    invalid,
  );
  hitTestTarget(target, "target", artifactPath, invalid);
  hitTestTarget(owner, "owner", artifactPath, invalid);
  const visibleValue = value.visible_rect ?? value.visibleRect;
  if (!isRecord(visibleValue))
    throw invalid("the artifact returned an invalid native hit visible rectangle", artifactPath);
  const column = requiredNumber(value, "column", artifactPath, invalid);
  const row = requiredNumber(value, "row", artifactPath, invalid);
  const visibleRect = {
    column: requiredNumber(visibleValue, "column", artifactPath, invalid),
    row: requiredNumber(visibleValue, "row", artifactPath, invalid),
    width: requiredNumber(visibleValue, "width", artifactPath, invalid),
    height: requiredNumber(visibleValue, "height", artifactPath, invalid),
  };
  const layer = enumValue(
    optionalString(value, "layer", artifactPath, invalid),
    ["content", "chrome", "popover", "modal", "system"] as const,
    "hit-test layer",
    artifactPath,
    invalid,
  );
  const paintOrder = requiredNumber(
    { paintOrder: value.paint_order ?? value.paintOrder },
    "paintOrder",
    artifactPath,
    invalid,
  );
  const { captured, selectionStartAllowed = value.selection_start_allowed } = value;
  if (typeof captured !== "boolean" || typeof selectionStartAllowed !== "boolean")
    throw invalid("the artifact returned invalid native hit capture flags", artifactPath);
  return Object.freeze({
    sequence,
    admissionId,
    transaction,
    sessionGeneration,
    sceneRevision,
    rootEpoch,
    pointerId,
    target: Object.freeze(target),
    owner: Object.freeze(owner),
    column,
    row,
    visibleRect: Object.freeze(visibleRect),
    layer,
    paintOrder,
    captured,
    selectionStartAllowed,
  });
}

function nativeInputRecord(
  raw: unknown,
  artifactPath: string,
  invalid: NativeInputInvalid,
): NativeInputRecord {
  if (!isRecord(raw))
    throw invalid("the artifact returned a non-object native parser record", artifactPath);
  const sequence = requiredString(raw, "sequence", artifactPath, invalid);
  const routeGeneration = raw.route_generation ?? raw.routeGeneration;
  if (typeof routeGeneration !== "string" || routeGeneration.length === 0)
    throw invalid("the artifact returned an invalid native parser route generation", artifactPath);
  const kind = requiredString(raw, "kind", artifactPath, invalid);
  const rawInputOffset = Object.hasOwn(raw, "input_offset") ? raw.input_offset : raw.inputOffset;
  const inputOffset = nativeInputOffset(rawInputOffset, kind, artifactPath, invalid);
  const target = optionalTarget(raw.target, artifactPath, invalid);
  const hitTestPresence = raw.hit_test_present ?? raw.hitTestPresent;
  if (hitTestPresence !== undefined && typeof hitTestPresence !== "boolean")
    throw invalid("the artifact returned an invalid native hit-test presence flag", artifactPath);
  const hasHitTestField = Object.hasOwn(raw, "hit_test") || Object.hasOwn(raw, "hitTest");
  // Preserve an explicit native miss. `null` is an authoritative Rust
  // hit-test result; collapsing it with `undefined` would silently fall back
  // to the TypeScript hit map and can dispatch through a disabled overlay.
  const hitTestValue = Object.hasOwn(raw, "hit_test") ? raw.hit_test : raw.hitTest;
  const hitTest = hasHitTestField
    ? nativeHitTestReceipt(hitTestValue, artifactPath, invalid)
    : hitTestPresence === true
      ? null
      : undefined;
  const event = parserEvent(raw, kind, routeGeneration, artifactPath, invalid);
  const record = Object.freeze({
    sequence,
    routeGeneration,
    inputOffset,
    event,
    target,
  });
  if (hitTest !== undefined) attachNativeRecordHitTest(record, hitTest);
  return record;
}

/** Decodes the records a native parser operation returned into host input events. */
export function nativeParserEvents(
  raw: unknown,
  artifactPath: string,
  invalid: NativeInputInvalid,
): readonly InputParserEvent[] {
  if (!Array.isArray(raw))
    throw invalid("the artifact returned non-array parser events", artifactPath);
  return Object.freeze(
    raw.map((record: unknown) => nativeInputRecord(record, artifactPath, invalid).event),
  );
}

function parserTextEvent(
  raw: Readonly<Record<string, unknown>>,
  routeGeneration: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): InputTextEvent {
  return Object.freeze({
    type: "text",
    text: requiredString(raw, "text", artifactPath, invalid),
    routeGeneration,
  });
}

function parserKeyEvent(
  raw: Readonly<Record<string, unknown>>,
  routeGeneration: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): InputKeyEvent {
  const eventType =
    optionalString(raw, "event_type", artifactPath, invalid) ??
    optionalString(raw, "eventType", artifactPath, invalid);
  const shiftedKey =
    optionalString(raw, "shifted_key", artifactPath, invalid) ??
    optionalString(raw, "shiftedKey", artifactPath, invalid);
  const baseLayoutKey =
    optionalString(raw, "base_layout_key", artifactPath, invalid) ??
    optionalString(raw, "baseLayoutKey", artifactPath, invalid);
  const text = optionalString(raw, "text", artifactPath, invalid);
  return Object.freeze({
    type: "key",
    key: requiredString(raw, "key", artifactPath, invalid),
    modifiers: modifiers(raw.modifiers, artifactPath, invalid),
    ...(eventType === undefined
      ? {}
      : {
          eventType: enumValue(
            eventType,
            ["press", "repeat", "release"] as const,
            "key phase",
            artifactPath,
            invalid,
          ),
        }),
    ...(shiftedKey === undefined ? {} : { shiftedKey }),
    ...(baseLayoutKey === undefined ? {} : { baseLayoutKey }),
    ...(text === undefined ? {} : { text }),
    routeGeneration,
  } satisfies InputKeyEvent);
}

function parserMouseEvent(
  raw: Readonly<Record<string, unknown>>,
  routeGeneration: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): InputMouseEvent {
  const action = enumValue(
    optionalString(raw, "action", artifactPath, invalid),
    ["cancel", "press", "release", "move", "wheel"] as const,
    "mouse action",
    artifactPath,
    invalid,
  );
  const button = enumValue(
    optionalString(raw, "button", artifactPath, invalid),
    ["none", "primary", "middle", "secondary"] as const,
    "mouse button",
    artifactPath,
    invalid,
  );
  const column = requiredNumber(raw, "column", artifactPath, invalid);
  const row = requiredNumber(raw, "row", artifactPath, invalid);
  const pointerIdRaw =
    optionalString(raw, "pointer_id", artifactPath, invalid) ??
    optionalString(raw, "pointerId", artifactPath, invalid);
  const pointerId =
    pointerIdRaw === undefined
      ? 0
      : Number(canonicalUint64(pointerIdRaw, "pointer id", artifactPath, invalid));
  if (!Number.isSafeInteger(pointerId) || pointerId > 0x7fffffff)
    throw invalid("the artifact returned an out-of-range native pointer id", artifactPath);
  const delta = signedDelta(raw.delta, "delta", artifactPath, invalid);
  const deltaColumn =
    optionalSignedDelta(raw.delta_column, "delta_column", artifactPath, invalid) ??
    optionalSignedDelta(raw.deltaColumn, "deltaColumn", artifactPath, invalid) ??
    0;
  return Object.freeze({
    type: "mouse",
    action,
    button,
    column,
    row,
    delta,
    deltaColumn,
    modifiers: modifiers(raw.modifiers, artifactPath, invalid),
    pointerId,
    device: "unknown",
    isPrimary: true,
    contactCount: 1,
    contactPolicy: "single-primary",
    routeGeneration,
  });
}

function parserReplyEvent(
  raw: Readonly<Record<string, unknown>>,
  routeGeneration: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): InputReplyEvent {
  return Object.freeze({
    type: "reply",
    kind: enumValue(
      optionalString(raw, "reply_kind", artifactPath, invalid) ??
        optionalString(raw, "replyKind", artifactPath, invalid),
      ["osc", "dcs", "apc", "csi", "ss3"] as const,
      "reply kind",
      artifactPath,
      invalid,
    ),
    command: requiredString(raw, "command", artifactPath, invalid),
    payload: requiredString(raw, "payload", artifactPath, invalid),
    routeGeneration,
  });
}

function parserControlEvent(
  raw: Readonly<Record<string, unknown>>,
  routeGeneration: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): InputControlEvent {
  return Object.freeze({
    type: "control",
    kind: enumValue(
      optionalString(raw, "control_kind", artifactPath, invalid) ??
        optionalString(raw, "controlKind", artifactPath, invalid),
      ["csi", "ss3", "osc", "dcs", "apc", "c0"] as const,
      "control kind",
      artifactPath,
      invalid,
    ),
    command: requiredString(raw, "command", artifactPath, invalid),
    recognized: requiredBoolean(raw, "recognized", artifactPath, invalid),
    routeGeneration,
  });
}

function parserResizeEvent(
  raw: Readonly<Record<string, unknown>>,
  routeGeneration: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): InputResizeEvent {
  return Object.freeze({
    type: "resize",
    columns: requiredNumber(raw, "columns", artifactPath, invalid),
    rows: requiredNumber(raw, "rows", artifactPath, invalid),
    routeGeneration,
  });
}

function parserSignalEvent(
  raw: Readonly<Record<string, unknown>>,
  routeGeneration: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): InputParserEvent {
  return Object.freeze({
    type: "signal",
    signal: enumValue(
      optionalString(raw, "signal", artifactPath, invalid),
      ["interrupt", "terminate", "quit", "hangup", "suspend", "window-change"] as const,
      "signal",
      artifactPath,
      invalid,
    ),
    routeGeneration,
  });
}

function parserCompositionEvent(
  raw: Readonly<Record<string, unknown>>,
  routeGeneration: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): InputTextEvent {
  const phase = enumValue(
    optionalString(raw, "composition", artifactPath, invalid),
    ["start", "update", "end", "cancel"] as const,
    "composition phase",
    artifactPath,
    invalid,
  );
  const preedit = requiredString(raw, "preedit", artifactPath, invalid);
  const cursor = requiredNumber(
    {
      cursor: raw.composition_cursor ?? raw.compositionCursor,
    },
    "cursor",
    artifactPath,
    invalid,
  );
  return Object.freeze({
    type: "text",
    text: preedit,
    composition: phase,
    preedit,
    compositionCursor: cursor,
    selectionStart: cursor,
    selectionEnd: cursor,
    routeGeneration,
  });
}

function parserErrorEvent(
  raw: Readonly<Record<string, unknown>>,
  routeGeneration: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): InputParserErrorEvent {
  const expected = stringArray(raw.expected, "expected", artifactPath, invalid);
  const received = stringArray(raw.received, "received", artifactPath, invalid);
  return Object.freeze({
    type: "error",
    code: enumValue(
      optionalString(raw, "error_code", artifactPath, invalid) ??
        optionalString(raw, "errorCode", artifactPath, invalid),
      [
        "SYTUI_INPUT_INVALID_TIMESTAMP",
        "SYTUI_INPUT_MALFORMED_UTF8",
        "SYTUI_INPUT_MALFORMED_CONTROL",
        "SYTUI_INPUT_SEQUENCE_TIMEOUT",
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "SYTUI_INPUT_ROUTE_TAIL_QUARANTINED",
        "SYTUI_INPUT_TRUNCATED",
      ] as const,
      "error code",
      artifactPath,
      invalid,
    ),
    class: enumValue(
      optionalString(raw, "error_class", artifactPath, invalid) ??
        optionalString(raw, "errorClass", artifactPath, invalid),
      ["invalid-input", "resource-limit", "stale-generation"] as const,
      "error class",
      artifactPath,
      invalid,
    ),
    terminalOutcome: enumValue(
      optionalString(raw, "terminal_outcome", artifactPath, invalid) ??
        optionalString(raw, "terminalOutcome", artifactPath, invalid),
      ["rejected", "unavailable"] as const,
      "terminal outcome",
      artifactPath,
      invalid,
    ),
    retryability: enumValue(
      optionalString(raw, "retryability", artifactPath, invalid),
      ["after-correction", "never"] as const,
      "retryability",
      artifactPath,
      invalid,
    ),
    expected,
    received,
    remedy: requiredString(raw, "remedy", artifactPath, invalid),
    routeGeneration,
  });
}

function parserEvent(
  raw: Readonly<Record<string, unknown>>,
  kind: string,
  routeGeneration: string,
  artifactPath: string,
  invalid: NativeInputInvalid,
): InputParserEvent {
  switch (kind) {
    case "text":
      return parserTextEvent(raw, routeGeneration, artifactPath, invalid);
    case "key":
      return parserKeyEvent(raw, routeGeneration, artifactPath, invalid);
    case "paste":
      return Object.freeze({
        type: "paste",
        text: requiredString(raw, "text", artifactPath, invalid),
        routeGeneration,
      });
    case "mouse":
      return parserMouseEvent(raw, routeGeneration, artifactPath, invalid);
    case "focus":
      return Object.freeze({
        type: "focus",
        focused: requiredBoolean(raw, "focused", artifactPath, invalid),
        routeGeneration,
      });
    case "reply":
      return parserReplyEvent(raw, routeGeneration, artifactPath, invalid);
    case "control":
      return parserControlEvent(raw, routeGeneration, artifactPath, invalid);
    case "resize":
      return parserResizeEvent(raw, routeGeneration, artifactPath, invalid);
    case "signal":
      return parserSignalEvent(raw, routeGeneration, artifactPath, invalid);
    case "composition":
      return parserCompositionEvent(raw, routeGeneration, artifactPath, invalid);
    case "eof":
      return Object.freeze({ type: "eof", routeGeneration });
    case "error":
      return parserErrorEvent(raw, routeGeneration, artifactPath, invalid);
    default:
      throw invalid(
        `the artifact returned an unknown native parser record kind ${kind}`,
        artifactPath,
      );
  }
}
