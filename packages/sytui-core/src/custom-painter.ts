import { contractSuccess, type ContractResult } from "@sytui/spec";

import {
  CURRENT_CUSTOM_PAINT_REVISION,
  CUSTOM_PAINT_CONTRACT_ID,
  customPaintRegistrationFor,
  type CustomPaintColor,
  type CustomPaintFallback,
  type CustomPaintPathCommand,
  type CustomPaintPayload,
  type CustomPaintPayloadKind,
  type CustomPaintPoint,
  type CustomPaintRect,
  type CustomPaintRegistry,
  type CustomPaintSemanticRole,
  type CustomPaintSemantics,
} from "./custom-paint.ts";
import type {
  CustomPaintPainter,
  CustomPaintPainterInvalidation,
  CustomPaintPainterInvalidationReason,
  CustomPaintPainterNode,
  CustomPaintPainterOptions,
  CustomPaintPainterProvenance,
} from "./custom-painter-types.ts";
import {
  MAX_CUSTOM_PAINT_CLIP_DEPTH,
  MAX_CUSTOM_PAINT_ID_BYTES,
  MAX_CUSTOM_PAINT_INVALIDATIONS,
  MAX_CUSTOM_PAINT_OPERATIONS,
  MAX_CUSTOM_PAINT_PATH_COMMANDS,
  MAX_CUSTOM_PAINT_TEXT_BYTES,
  containsPainterRect,
  customPaintFailure,
  hasPainterCursor,
  hasPainterSegment,
  intersectPainterRect,
  isRecord,
  painterColor,
  painterFallback,
  painterPoint,
  painterRect,
  painterSemantics,
  painterText,
  pointInPainterRect,
  requiredPainterText,
  sameValue,
  validatePainterPath,
  clonePathCommand,
} from "./custom-painter-validation.ts";

const FREEZE = Object.freeze;

interface PainterRegistrationSchema {
  readonly revision: string;
  readonly payload: CustomPaintPayloadKind;
  readonly fallback: CustomPaintFallback;
}

const PAINTER_REGISTRATIONS = new WeakMap<object, Map<string, PainterRegistrationSchema>>();

/** Maximum number of retained clip scopes for one painter. */
export const MAX_CUSTOM_PAINT_PAINTER_CLIP_DEPTH = MAX_CUSTOM_PAINT_CLIP_DEPTH;
/** Maximum number of invalidation requests retained by one painter. */
export const MAX_CUSTOM_PAINT_PAINTER_INVALIDATIONS = MAX_CUSTOM_PAINT_INVALIDATIONS;
/** Maximum number of path commands retained by one painter. */
export const MAX_CUSTOM_PAINT_PAINTER_COMMANDS = MAX_CUSTOM_PAINT_PATH_COMMANDS;
/** Maximum number of retained painter state changes. */
export const MAX_CUSTOM_PAINT_PAINTER_OPERATIONS = MAX_CUSTOM_PAINT_OPERATIONS;

interface CapturedPainterOptions {
  readonly registry: CustomPaintRegistry;
  readonly id: string;
  readonly revision: string;
  readonly bounds: CustomPaintRect;
  readonly clip: CustomPaintRect | null;
  readonly damage: CustomPaintRect;
  readonly fallback: CustomPaintFallback;
  readonly semantics: CustomPaintSemantics;
  readonly payload: CustomPaintPayloadKind | null;
}

function capturePainterOptions(options: CustomPaintPainterOptions): CapturedPainterOptions {
  if (!isRecord(options)) throw new TypeError("custom paint painter options were malformed");
  const registry = options.registry;
  if (
    !isRecord(registry) ||
    typeof registry.register !== "function" ||
    typeof registry.node !== "function"
  ) {
    throw new TypeError("custom paint painter registry was malformed");
  }
  const id = requiredPainterText(options.id, MAX_CUSTOM_PAINT_ID_BYTES, "custom paint painter id");
  const revision = requiredPainterText(
    options.revision ?? CURRENT_CUSTOM_PAINT_REVISION,
    MAX_CUSTOM_PAINT_ID_BYTES,
    "custom paint painter revision",
  );
  const bounds = painterRect(options.bounds, "custom paint painter bounds");
  const clip =
    options.clip === undefined || options.clip === null
      ? bounds
      : intersectPainterRect(bounds, painterRect(options.clip, "custom paint painter clip"));
  const damage = painterRect(options.damage ?? bounds, "custom paint painter damage");
  if (!containsPainterRect(bounds, damage)) {
    throw new RangeError("custom paint painter damage must stay inside assigned bounds");
  }
  const fallback = painterFallback(options.fallback);
  const semantics = painterSemantics(options.semantics ?? { label: id, role: "graphic" });
  const payload = options.payload;
  if (payload !== undefined && payload !== "solid" && payload !== "text" && payload !== "path") {
    throw new TypeError("custom paint painter payload kind was unsupported");
  }
  return FREEZE({
    bounds,
    clip,
    damage,
    fallback,
    id,
    payload: payload ?? null,
    registry,
    revision,
    semantics,
  });
}

/** Create a retained Canvas-like painter over one registry-owned PaintIR node. */
export function createCustomPaintPainter(
  options: CustomPaintPainterOptions,
): ContractResult<CustomPaintPainter> {
  try {
    return contractSuccess(FREEZE(new RetainedPainter(capturePainterOptions(options))));
  } catch (cause: unknown) {
    return customPaintFailure(cause);
  }
}

/** Throwing convenience spelling for applications that validate at startup. */
export function createCustomPainter(options: CustomPaintPainterOptions): CustomPaintPainter {
  const result = createCustomPaintPainter(options);
  if (!result.ok) throw new TypeError(result.error.code);
  return result.value;
}

/** Canvas terminology alias for the retained custom-paint factory. */
export const createCanvasPainter = createCustomPainter;

class RetainedPainter implements CustomPaintPainter {
  #options: CapturedPainterOptions;
  #payloadKind: CustomPaintPayloadKind | null;
  #committedPath: CustomPaintPathCommand[] = [];
  #pendingPath: CustomPaintPathCommand[] = [];
  #pathFill: CustomPaintColor | null = null;
  #text = "";
  #textBytes = 0;
  #semantics: CustomPaintSemantics;
  #clipStack: Array<CustomPaintRect | null>;
  #registeredKind: CustomPaintPayloadKind | null = null;
  #cachedNode: CustomPaintPainterNode | null = null;
  #dirty = true;
  #removalPending = false;
  #hasVisualOutput = false;
  #operationCount = 0;
  #invalidationEpoch = 0n;
  #nextInvalidationSequence = 0;
  #invalidations: CustomPaintPainterInvalidation[] = [];

  constructor(options: CapturedPainterOptions) {
    this.#options = options;
    this.#payloadKind = options.payload;
    this.#semantics = options.semantics;
    this.#clipStack = [options.clip];
  }

  get id(): string {
    return this.#options.id;
  }
  get revision(): string {
    return this.#options.revision;
  }
  get bounds(): CustomPaintRect {
    return this.#options.bounds;
  }
  get clip(): CustomPaintRect | null {
    return this.#clipStack[this.#clipStack.length - 1] ?? null;
  }
  get damage(): CustomPaintRect {
    return this.#options.damage;
  }
  get fallback(): CustomPaintFallback {
    return this.#options.fallback;
  }
  get semantics(): CustomPaintSemantics {
    return this.#semantics;
  }
  get payloadKind(): CustomPaintPayloadKind | null {
    return this.#payloadKind;
  }
  get dirty(): boolean {
    return this.#dirty;
  }
  get invalidationEpoch(): bigint {
    return this.#invalidationEpoch;
  }
  get invalidations(): readonly CustomPaintPainterInvalidation[] {
    return FREEZE(this.#invalidations.slice());
  }
  get operations(): number {
    return this.#operationCount;
  }
  get provenance(): CustomPaintPainterProvenance {
    return FREEZE({
      contractId: CUSTOM_PAINT_CONTRACT_ID,
      invalidationEpoch: String(this.#invalidationEpoch),
      operationCount: this.#operationCount,
      painterId: this.#options.id,
      revision: this.#options.revision,
    });
  }

  clear(): CustomPaintPainter {
    this.#reserveOperation();
    this.#committedPath = [];
    this.#pendingPath = [];
    this.#pathFill = null;
    this.#text = "";
    this.#textBytes = 0;
    this.#payloadKind = this.#registeredKind ?? this.#options.payload;
    this.#cachedNode = null;
    this.#removalPending = true;
    this.#hasVisualOutput = false;
    return this;
  }

  fillRect(rect: CustomPaintRect, color: CustomPaintColor): CustomPaintPainter;
  fillRect(
    x: number,
    y: number,
    width: number,
    height: number,
    color: CustomPaintColor,
  ): CustomPaintPainter;
  fillRect(
    rectOrX: CustomPaintRect | number,
    colorOrY: CustomPaintColor | number,
    width?: number,
    height?: number,
    numericColor?: CustomPaintColor,
  ): CustomPaintPainter {
    const rect =
      typeof rectOrX === "number"
        ? {
            height: height ?? 0,
            width: width ?? 0,
            x: rectOrX,
            y: typeof colorOrY === "number" ? colorOrY : 0,
          }
        : rectOrX;
    const color = typeof colorOrY === "number" ? numericColor : colorOrY;
    if (color === undefined)
      throw new TypeError("custom paint painter rectangle color was missing");
    const next = painterRect(rect, "custom paint painter rectangle");
    if (!containsPainterRect(this.#options.bounds, next)) {
      throw new RangeError("custom paint painter rectangle escaped assigned bounds");
    }
    this.#commitPath(
      [
        { kind: "move-to", point: { x: next.x, y: next.y } },
        { kind: "line-to", point: { x: next.x + next.width, y: next.y } },
        {
          kind: "line-to",
          point: { x: next.x + next.width, y: next.y + next.height },
        },
        { kind: "line-to", point: { x: next.x, y: next.y + next.height } },
        { kind: "close" },
      ],
      color,
    );
    return this;
  }

  drawRect(rect: CustomPaintRect, color: CustomPaintColor): CustomPaintPainter;
  drawRect(
    x: number,
    y: number,
    width: number,
    height: number,
    color: CustomPaintColor,
  ): CustomPaintPainter;
  drawRect(
    rectOrX: CustomPaintRect | number,
    colorOrY: CustomPaintColor | number,
    width?: number,
    height?: number,
    numericColor?: CustomPaintColor,
  ): CustomPaintPainter {
    if (typeof rectOrX === "number") {
      if (typeof colorOrY !== "number" || numericColor === undefined) {
        throw new TypeError("custom paint painter rectangle arguments were malformed");
      }
      return this.fillRect(rectOrX, colorOrY, width ?? 0, height ?? 0, numericColor);
    }
    if (typeof colorOrY === "number") {
      throw new TypeError("custom paint painter rectangle arguments were malformed");
    }
    return this.fillRect(rectOrX, colorOrY);
  }

  drawLine(
    from: CustomPaintPoint,
    to: CustomPaintPoint,
    color: CustomPaintColor,
  ): CustomPaintPainter {
    this.#commitPath(
      [
        { kind: "move-to", point: from },
        { kind: "line-to", point: to },
      ],
      color,
    );
    return this;
  }

  solid(color: CustomPaintColor): CustomPaintPainter {
    const next = painterColor(color);
    this.#checkKind("solid");
    this.#reserveOperation();
    this.#choose("solid");
    this.#pathFill = next;
    this.#removalPending = false;
    this.#hasVisualOutput = true;
    return this;
  }

  drawText(value: string): CustomPaintPainter {
    const textValue = painterText(value, MAX_CUSTOM_PAINT_TEXT_BYTES, "custom paint text");
    const text = textValue.value;
    const textBytes = textValue.bytes;
    if (this.#textBytes + textBytes > MAX_CUSTOM_PAINT_TEXT_BYTES) {
      throw new RangeError(
        `custom paint painter text exceeds maximum ${MAX_CUSTOM_PAINT_TEXT_BYTES}`,
      );
    }
    this.#checkKind("text");
    this.#reserveOperation();
    this.#choose("text");
    this.#text += text;
    this.#textBytes += textBytes;
    this.#removalPending = false;
    this.#hasVisualOutput = true;
    return this;
  }

  fillText(value: string): CustomPaintPainter {
    return this.drawText(value);
  }

  setText(value: string): CustomPaintPainter {
    const next = painterText(value, MAX_CUSTOM_PAINT_TEXT_BYTES, "custom paint text");
    this.#checkKind("text");
    this.#reserveOperation();
    this.#choose("text");
    this.#text = next.value;
    this.#textBytes = next.bytes;
    this.#removalPending = false;
    this.#hasVisualOutput = true;
    return this;
  }

  beginPath(): CustomPaintPainter {
    this.#checkKind("path");
    this.#reserveOperation();
    this.#choose("path");
    this.#pendingPath = [];
    return this;
  }

  moveTo(point: CustomPaintPoint): CustomPaintPainter {
    return this.#addPath({ kind: "move-to", point }, "move-to");
  }

  lineTo(point: CustomPaintPoint): CustomPaintPainter {
    return this.#addPath({ kind: "line-to", point }, "line-to");
  }

  quadTo(control: CustomPaintPoint, to: CustomPaintPoint): CustomPaintPainter {
    return this.#addPath({ control, kind: "quad-to", to }, "quadratic curve");
  }

  quadraticCurveTo(control: CustomPaintPoint, to: CustomPaintPoint): CustomPaintPainter {
    return this.quadTo(control, to);
  }

  cubicTo(
    controlA: CustomPaintPoint,
    controlB: CustomPaintPoint,
    to: CustomPaintPoint,
  ): CustomPaintPainter {
    return this.#addPath({ controlA, controlB, kind: "cubic-to", to }, "cubic curve");
  }

  bezierCurveTo(
    controlA: CustomPaintPoint,
    controlB: CustomPaintPoint,
    to: CustomPaintPoint,
  ): CustomPaintPainter {
    return this.cubicTo(controlA, controlB, to);
  }

  closePath(): CustomPaintPainter {
    return this.#addPath({ kind: "close" }, "close path");
  }

  fillPath(
    commands: readonly CustomPaintPathCommand[],
    fill: CustomPaintColor,
  ): CustomPaintPainter {
    this.#commitPath(commands, fill);
    return this;
  }

  drawPath(
    commands: readonly CustomPaintPathCommand[],
    fill: CustomPaintColor,
  ): CustomPaintPainter {
    return this.fillPath(commands, fill);
  }

  fill(color?: CustomPaintColor): CustomPaintPainter {
    if (this.#pendingPath.length === 0)
      return color === undefined ? this.solid({ red: 0, green: 0, blue: 0 }) : this.solid(color);
    this.#commitPath(this.#pendingPath, color ?? this.#pathFill ?? { red: 0, green: 0, blue: 0 });
    return this;
  }

  pushClip(rect: CustomPaintRect): CustomPaintPainter {
    if (this.#hasVisualOutput) {
      throw new TypeError("custom paint painter clips are immutable after drawing");
    }
    if (this.#clipStack.length >= MAX_CUSTOM_PAINT_CLIP_DEPTH) {
      throw new RangeError(
        `custom paint painter clip depth exceeds maximum ${MAX_CUSTOM_PAINT_CLIP_DEPTH}`,
      );
    }
    const next = painterRect(rect, "custom paint painter clip");
    const current = this.#clipStack[this.#clipStack.length - 1];
    const clipped = current === null ? null : intersectPainterRect(current, next);
    this.#reserveOperation();
    this.#clipStack.push(clipped);
    return this;
  }

  clipRect(rect: CustomPaintRect): CustomPaintPainter {
    return this.pushClip(rect);
  }

  save(): CustomPaintPainter {
    if (this.#hasVisualOutput) {
      throw new TypeError("custom paint painter clips are immutable after drawing");
    }
    if (this.#clipStack.length >= MAX_CUSTOM_PAINT_CLIP_DEPTH) {
      throw new RangeError(
        `custom paint painter clip depth exceeds maximum ${MAX_CUSTOM_PAINT_CLIP_DEPTH}`,
      );
    }
    this.#reserveOperation();
    this.#clipStack.push(this.#clipStack[this.#clipStack.length - 1]);
    return this;
  }

  popClip(): CustomPaintPainter {
    if (this.#hasVisualOutput) {
      throw new TypeError("custom paint painter clips are immutable after drawing");
    }
    if (this.#clipStack.length === 1)
      throw new RangeError("custom paint painter clip stack is empty");
    this.#reserveOperation();
    this.#clipStack.pop();
    return this;
  }

  restore(): CustomPaintPainter {
    return this.popClip();
  }

  setSemantics(value: CustomPaintSemantics): CustomPaintPainter {
    const next = painterSemantics(value);
    this.#reserveOperation();
    this.#semantics = next;
    return this;
  }

  setTextMetadata(value: {
    readonly label: string;
    readonly value?: string;
    readonly description?: string;
    readonly role?: CustomPaintSemanticRole;
  }): CustomPaintPainter {
    return this.setSemantics({
      description: value.description,
      label: value.label,
      role: value.role ?? this.#semantics.role,
      value: value.value,
    });
  }

  invalidate(
    rect: CustomPaintRect = this.#options.bounds,
    reason: CustomPaintPainterInvalidationReason = "explicit",
  ): CustomPaintPainterInvalidation {
    if (reason !== "draw" && reason !== "clip" && reason !== "semantics" && reason !== "explicit") {
      throw new TypeError("custom paint painter invalidation reason was unsupported");
    }
    if (this.#invalidations.length >= MAX_CUSTOM_PAINT_INVALIDATIONS) {
      throw new RangeError(
        `custom paint painter invalidations exceed maximum ${MAX_CUSTOM_PAINT_INVALIDATIONS}`,
      );
    }
    const next = painterRect(rect, "custom paint painter invalidation");
    if (!containsPainterRect(this.#options.bounds, next)) {
      throw new RangeError("custom paint painter invalidation escaped assigned bounds");
    }
    this.#reserveOperation();
    this.#invalidationEpoch += 1n;
    this.#nextInvalidationSequence += 1;
    const request = FREEZE({
      kind: "custom-paint-invalidation",
      painterId: this.#options.id,
      reason,
      rect: next,
      revision: this.#options.revision,
      sequence: this.#nextInvalidationSequence,
    });
    this.#invalidations.push(request);
    this.#dirty = true;
    return request;
  }

  drainInvalidations(): readonly CustomPaintPainterInvalidation[] {
    if (this.#invalidations.length === 0) return FREEZE([]);
    this.#reserveOperation(false);
    const result = FREEZE(this.#invalidations.slice());
    this.#invalidations = [];
    return result;
  }

  paint(): ContractResult<CustomPaintPainterNode> {
    if (!this.#dirty && this.#cachedNode !== null) return contractSuccess(this.#cachedNode);
    return this.#build();
  }

  render(): ContractResult<CustomPaintPainterNode> {
    return this.paint();
  }

  toNode(): ContractResult<CustomPaintPainterNode> {
    return this.paint();
  }

  toPaintIR(): ContractResult<CustomPaintPainterNode> {
    return this.paint();
  }

  snapshot(): ContractResult<CustomPaintPainterNode> {
    return this.paint();
  }

  flush(): ContractResult<CustomPaintPainterNode | null> {
    if (
      !this.#dirty ||
      this.#removalPending ||
      this.#payloadKind === null ||
      this.clip === null ||
      (this.#payloadKind === "path" && this.#committedPath.length === 0) ||
      (this.#payloadKind === "text" && this.#text.length === 0)
    ) {
      if (this.#dirty) {
        this.#cachedNode = null;
        this.#removalPending = false;
        this.#dirty = false;
      }
      return contractSuccess(null);
    }
    return this.paint();
  }

  build(): ContractResult<CustomPaintPainterNode> {
    return this.paint();
  }

  fallbackValue(): CustomPaintFallback {
    return this.#options.fallback;
  }

  #choose(kind: CustomPaintPayloadKind): void {
    this.#checkKind(kind);
    if (this.#payloadKind === null) this.#payloadKind = kind;
  }

  #checkKind(kind: CustomPaintPayloadKind): void {
    if (this.#payloadKind !== null && this.#payloadKind !== kind) {
      throw new TypeError(
        `custom paint painter cannot mix ${this.#payloadKind} and ${kind} payloads`,
      );
    }
    if (this.#registeredKind !== null && this.#registeredKind !== kind) {
      throw new TypeError("custom paint painter payload kind changed after registration");
    }
  }

  #reserveOperation(markDirty = true): void {
    if (this.#operationCount >= MAX_CUSTOM_PAINT_OPERATIONS) {
      throw new RangeError(
        `custom paint painter operations exceed maximum ${MAX_CUSTOM_PAINT_OPERATIONS}`,
      );
    }
    if (markDirty) this.#dirty = true;
    this.#operationCount += 1;
  }

  #addPath(command: CustomPaintPathCommand, label: string): CustomPaintPainter {
    let next = command;
    if (command.kind === "move-to" || command.kind === "line-to") {
      next = { kind: command.kind, point: this.#pathPoint(command.point, label) };
    } else if (command.kind === "quad-to") {
      next = {
        control: this.#pathPoint(command.control, `${label} control`),
        kind: command.kind,
        to: this.#pathPoint(command.to, `${label} endpoint`),
      };
    } else if (command.kind === "cubic-to") {
      next = {
        controlA: this.#pathPoint(command.controlA, `${label} first control`),
        controlB: this.#pathPoint(command.controlB, `${label} second control`),
        kind: command.kind,
        to: this.#pathPoint(command.to, `${label} endpoint`),
      };
    }
    if (next.kind !== "move-to" && !hasPainterCursor(this.#pendingPath)) {
      throw new TypeError(`${label} draws before a move-to command`);
    }
    if (next.kind === "close" && !hasPainterCursor(this.#pendingPath)) {
      throw new TypeError(`${label} closes before a move-to command`);
    }
    if (this.#committedPath.length + this.#pendingPath.length >= MAX_CUSTOM_PAINT_PATH_COMMANDS) {
      throw new RangeError(
        `custom paint painter path commands exceed maximum ${MAX_CUSTOM_PAINT_PATH_COMMANDS}`,
      );
    }
    const copy = clonePathCommand(next);
    this.#checkKind("path");
    this.#reserveOperation();
    this.#choose("path");
    this.#pendingPath.push(copy);
    return this;
  }

  #pathPoint(point: CustomPaintPoint, label: string): CustomPaintPoint {
    const next = painterPoint(point, label);
    if (!pointInPainterRect(next, this.#options.bounds))
      throw new RangeError(`${label} escaped assigned bounds`);
    return next;
  }

  #commitPath(commands: readonly CustomPaintPathCommand[], fill: CustomPaintColor): void {
    const normalized = painterColor(fill);
    validatePainterPath(commands, this.#options.bounds);
    if (commands.length === 0 || !hasPainterSegment(commands))
      throw new TypeError("custom paint painter path had no drawable segment");
    if (this.#pathFill !== null && !sameValue(this.#pathFill, normalized)) {
      throw new TypeError("custom paint painter path fill changed within one node");
    }
    if (this.#committedPath.length + commands.length > MAX_CUSTOM_PAINT_PATH_COMMANDS) {
      throw new RangeError(
        `custom paint painter path commands exceed maximum ${MAX_CUSTOM_PAINT_PATH_COMMANDS}`,
      );
    }
    const copies: CustomPaintPathCommand[] = [];
    for (const command of commands) copies.push(clonePathCommand(command));
    this.#checkKind("path");
    this.#reserveOperation();
    this.#choose("path");
    this.#pathFill = normalized;
    this.#committedPath.push(...copies);
    this.#pendingPath = [];
    this.#removalPending = false;
    this.#hasVisualOutput = true;
  }

  #build(): ContractResult<CustomPaintPainterNode> {
    try {
      const kind = this.#payloadKind;
      if (kind === null) throw new TypeError("custom paint painter has no draw output");
      if (kind === "path" && this.#committedPath.length === 0)
        throw new TypeError("custom paint painter has no committed path output");
      if (kind === "text" && this.#text.length === 0)
        throw new TypeError("custom paint painter has no text output");
      const clip = this.clip;
      if (clip === null)
        return customPaintFailure(new TypeError("custom paint painter is clipped"));
      const payload: CustomPaintPayload =
        kind === "path"
          ? {
              commands: this.#committedPath.map(clonePathCommand),
              fill: this.#pathFill ?? { red: 0, green: 0, blue: 0 },
              kind,
            }
          : kind === "text"
            ? { kind, text: this.#text }
            : { color: this.#pathFill ?? { red: 0, green: 0, blue: 0 }, kind };
      const registration = this.#ensureRegistration(kind);
      if (!registration.ok) return { error: registration.error, ok: false };
      const result = this.#options.registry.node({
        bounds: this.#options.bounds,
        clip: sameValue(clip, this.#options.bounds) ? null : clip,
        damage: this.#options.damage,
        id: this.#options.id,
        payload,
        revision: this.#options.revision,
        semantics: this.#semantics,
      });
      if (!result.ok) return { error: result.error, ok: false };
      const node = FREEZE({ ...result.value, provenance: this.provenance });
      this.#cachedNode = node;
      this.#dirty = false;
      return contractSuccess(node);
    } catch (cause: unknown) {
      return customPaintFailure(cause);
    }
  }

  #ensureRegistration(kind: CustomPaintPayloadKind): ContractResult<true> {
    const schema = FREEZE({
      fallback: this.#options.fallback,
      payload: kind,
      revision: this.#options.revision,
    });
    let registrations = PAINTER_REGISTRATIONS.get(this.#options.registry);
    if (registrations === undefined) {
      registrations = new Map();
      PAINTER_REGISTRATIONS.set(this.#options.registry, registrations);
    }
    const existingRegistration =
      customPaintRegistrationFor(this.#options.registry, this.#options.id) ??
      this.#options.registry.registration?.(this.#options.id);
    const existing =
      existingRegistration === undefined
        ? registrations.get(this.#options.id)
        : {
            fallback: existingRegistration.fallback,
            payload: existingRegistration.payload,
            revision: existingRegistration.revision,
          };
    if (existing !== undefined) {
      if (
        existing.revision !== schema.revision ||
        existing.payload !== schema.payload ||
        !sameValue(existing.fallback, schema.fallback)
      ) {
        const failure = customPaintFailure(
          new TypeError("custom paint painter registration conflicts with an existing schema"),
        );
        if (!failure.ok) return { error: failure.error, ok: false };
      }
      this.#registeredKind = kind;
      return contractSuccess(true);
    }
    const registration = this.#options.registry.register({
      fallback: schema.fallback,
      id: this.#options.id,
      payload: kind,
      revision: this.#options.revision,
    });
    if (!registration.ok) return { error: registration.error, ok: false };
    registrations.set(this.#options.id, schema);
    this.#registeredKind = kind;
    return contractSuccess(true);
  }
}

export const createCustomPaintPainterExtension = createCustomPaintPainter;
