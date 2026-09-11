import type { AccessibilityNode, CellFrame } from "@sytui/spec";

import type { ComponentTestRenderer } from "./component-renderer.ts";
import type {
  ComponentTestRoleQueryOptions,
  ComponentTestScreen,
  ComponentTestScreenMatch,
  ComponentTestTextMatcher,
  ComponentTestTextQueryOptions,
  ComponentTestWaitForTextOptions,
  ComponentTestWaitOptions,
} from "./component-renderer-types.ts";

/** A visual overlay rectangle used to remove covered text from captures. */
export interface FrameCaptureOverlay {
  readonly id: string;
  readonly logicalRootId?: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly opaque: boolean;
  readonly zIndex: number;
  readonly sourceOrder: number;
}

interface FrameCaptureOcclusion {
  readonly occludedSpanIds: ReadonlySet<string>;
}

const frameCaptureOcclusion = new WeakMap<CellFrame, FrameCaptureOcclusion>();

/** Associate native overlay ownership with one immutable frame projection. */
export function registerFrameCaptureOverlays(
  frame: CellFrame,
  overlays: readonly FrameCaptureOverlay[],
  sourceOwners: ReadonlyMap<string, string> = new Map(),
): void {
  const visibleOverlays = overlays.filter(
    (overlay) =>
      overlay.width > 0 &&
      overlay.height > 0 &&
      Number.isSafeInteger(overlay.x) &&
      Number.isSafeInteger(overlay.y) &&
      Number.isSafeInteger(overlay.width) &&
      Number.isSafeInteger(overlay.height),
  );
  const owners = new Map(visibleOverlays.map((overlay) => [overlay.id, overlay] as const));
  const opaqueOverlays = visibleOverlays.filter((overlay) => overlay.opaque);
  const occludedSpanIds = new Set<string>();
  for (const span of frame.spans) {
    const covered = opaqueOverlays.filter((overlay) => spansOverlap(span, overlay));
    if (covered.length === 0) continue;
    const sourceOwner = sourceOwners.get(span.id);
    if (sourceOwner !== undefined) {
      const sourceOverlay = owners.get(sourceOwner);
      if (
        sourceOverlay === undefined ||
        covered.some(
          (overlay) =>
            !sameLogicalOverlay(overlay, sourceOverlay) && higherOverlay(overlay, sourceOverlay),
        )
      ) {
        occludedSpanIds.add(span.id);
      }
      continue;
    }
    const owner = owners.get(span.semanticOwner);
    if (owner === undefined || covered.some((overlay) => higherOverlay(overlay, owner))) {
      occludedSpanIds.add(span.id);
    }
  }
  frameCaptureOcclusion.set(frame, Object.freeze({ occludedSpanIds }));
}

function spansOverlap(span: CellFrame["spans"][number], overlay: FrameCaptureOverlay): boolean {
  return (
    span.row < overlay.y + overlay.height &&
    span.row + 1 > overlay.y &&
    span.startColumn < overlay.x + overlay.width &&
    span.startColumn + span.width > overlay.x
  );
}

function higherOverlay(left: FrameCaptureOverlay, right: FrameCaptureOverlay): boolean {
  return (
    left.zIndex > right.zIndex ||
    (left.zIndex === right.zIndex && left.sourceOrder > right.sourceOrder)
  );
}

function sameLogicalOverlay(left: FrameCaptureOverlay, right: FrameCaptureOverlay): boolean {
  return (
    left.logicalRootId !== undefined &&
    right.logicalRootId !== undefined &&
    left.logicalRootId === right.logicalRootId
  );
}

export function frameSpanIsVisible(frame: CellFrame, spanId: string): boolean {
  return !frameCaptureOcclusion.get(frame)?.occludedSpanIds.has(spanId);
}

export function createScreen(renderer: ComponentTestRenderer): ComponentTestScreen {
  const screen: ComponentTestScreen = {
    get text(): string {
      return captureFrameText(renderer.frame);
    },
    captureText: () => captureFrameText(renderer.frame),
    queryFocused: () => renderer.semantic.focusedNodeId,
    getByText: (text: ComponentTestTextMatcher, options?: ComponentTestTextQueryOptions) =>
      getByText(renderer, text, options),
    queryByText: (text: ComponentTestTextMatcher, options?: ComponentTestTextQueryOptions) =>
      queryByText(renderer, text, options),
    queryByRole: (role: AccessibilityNode["role"], options?: ComponentTestRoleQueryOptions) =>
      queryByRole(renderer, role, options),
    getByRole: (role: AccessibilityNode["role"], options?: ComponentTestRoleQueryOptions) =>
      getByRole(renderer, role, options),
    assertFocus: (expected) => assertFocus(renderer, expected),
    waitFor<Value>(
      assertion: () => Value | Promise<Value>,
      options?: ComponentTestWaitOptions,
    ): Promise<Value> {
      return waitFor(renderer, assertion, options);
    },
    waitForText: (text: ComponentTestTextMatcher, options?: ComponentTestWaitForTextOptions) =>
      waitForText(renderer, text, options),
  };
  return Object.freeze(screen);
}

export function assertFocus(renderer: ComponentTestRenderer, expected: string | null): void {
  if (expected !== null && expected.length > 4_194_304) {
    throw new RangeError("screen: focused node ID exceeds 4194304 characters");
  }
  const actual = renderer.semantic.focusedNodeId;
  if (actual !== expected) {
    throw new Error(
      `screen: focused node ID expected ${describeFocus(expected)} but received ${describeFocus(actual)}`,
    );
  }
}

function describeFocus(value: string | null): string {
  return value === null ? "null" : JSON.stringify(value);
}

export function getByText(
  renderer: ComponentTestRenderer,
  text: ComponentTestTextMatcher,
  options: ComponentTestTextQueryOptions = {},
): ComponentTestScreenMatch {
  const match = queryByText(renderer, text, options);
  if (match !== null) return match;
  throw new Error(`screen: text ${matcherDescription(text)} not found`);
}

async function waitFor<Value>(
  renderer: ComponentTestRenderer,
  assertion: () => Value | Promise<Value>,
  options: ComponentTestWaitOptions = {},
): Promise<Value> {
  const attempts = checkedWaitAttempts(options.attempts);
  let lastError: unknown = new Error("screen: waitFor predicate did not pass");
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const idle = await renderer.idle();
    if (!idle.ok) throw new Error(idle.error.received.join(", "));
    try {
      const value = await assertion();
      if (value !== false) return value;
      lastError = new Error("screen: waitFor predicate returned false");
    } catch (cause: unknown) {
      lastError = cause;
    }
    if (attempt + 1 < attempts) await Promise.resolve();
  }
  throw toError(lastError);
}

async function waitForText(
  renderer: ComponentTestRenderer,
  text: ComponentTestTextMatcher,
  options: ComponentTestWaitForTextOptions = {},
): Promise<ComponentTestScreenMatch> {
  return waitFor(
    renderer,
    () => {
      const match = queryByText(renderer, text, options);
      if (match === null) throw new Error(`screen: text ${matcherDescription(text)} not found`);
      return match;
    },
    options,
  );
}

export function captureFrameText(frame: CellFrame): string {
  return captureFrameLines(frame)
    .join("\n")
    .replace(/[ \t]+$/gmu, "")
    .replace(/\n+$/u, "");
}

function captureFrameLines(frame: CellFrame): readonly string[] {
  const lines = Array.from({ length: frame.rows }, () => "");
  const columns = Array.from({ length: frame.rows }, () => 0);
  const spans = [...frame.spans].toSorted(
    (left, right) =>
      left.row - right.row ||
      left.startColumn - right.startColumn ||
      left.id.localeCompare(right.id),
  );
  for (const span of spans) {
    const line = lines[span.row];
    const column = columns[span.row];
    if (line === undefined || column === undefined || !frameSpanIsVisible(frame, span.id)) continue;
    const gap = span.startColumn - column;
    lines[span.row] = `${line}${gap > 0 ? " ".repeat(gap) : ""}${span.text}`;
    columns[span.row] = Math.max(column, span.startColumn + span.width);
  }
  return Object.freeze(lines.map((line) => line.replace(/[ \t]+$/u, "")));
}

export function queryByText(
  renderer: ComponentTestRenderer,
  text: ComponentTestTextMatcher,
  options: ComponentTestTextQueryOptions = {},
): ComponentTestScreenMatch | null {
  const matcher = textMatcher(text);
  const exact = options.exact ?? true;
  const lines = captureFrameLines(renderer.frame);
  const visibleRows = new Set<number>();
  let visibleLine: string | undefined;
  for (let row = 0; row < lines.length; row += 1) {
    const line = lines[row];
    if (line !== undefined && matchesText(line, matcher, exact)) {
      visibleRows.add(row);
      visibleLine ??= line;
    }
  }
  if (visibleLine === undefined) return null;

  const matches: ComponentTestScreenMatch[] = [];
  const nodes = new Map<string, AccessibilityNode>(
    renderer.accessibility.nodes.map((node) => [node.id, node] as const),
  );
  for (const projection of renderer.accessibility.textualProjection) {
    if (!matchesText(projection.text, matcher, exact)) continue;
    const node = nodes.get(projection.nodeId);
    if (
      node !== undefined &&
      nativeOwnerMatches(renderer.frame, node.id, matcher, exact, visibleRows)
    ) {
      matches.push(screenMatch(node, projection.text));
    }
  }
  if (matches.length > 1) {
    throw new Error(`screen: text query matched ${matches.length} accessibility nodes`);
  }
  const match = matches[0];
  if (match !== undefined) return match;
  return screenMatch(null, visibleLine);
}

function nativeOwnerMatches(
  frame: CellFrame,
  nodeId: string,
  matcher: ComponentTestTextMatcher,
  exact: boolean,
  visibleRows: ReadonlySet<number>,
): boolean {
  const lines = new Map<number, string>();
  const columns = new Map<number, number>();
  const spans = frame.spans
    .filter((span) => span.semanticOwner === nodeId)
    .toSorted(
      (left, right) =>
        left.row - right.row ||
        left.startColumn - right.startColumn ||
        left.id.localeCompare(right.id),
    );
  for (const span of spans) {
    if (!frameSpanIsVisible(frame, span.id)) continue;
    const line = lines.get(span.row) ?? "";
    const column = columns.get(span.row) ?? 0;
    const gap = span.startColumn - column;
    lines.set(span.row, `${line}${gap > 0 ? " ".repeat(gap) : ""}${span.text}`);
    columns.set(span.row, Math.max(column, span.startColumn + span.width));
  }
  for (const [row, line] of lines) {
    if (visibleRows.has(row) && matchesText(line, matcher, exact)) return true;
  }
  return false;
}

export function getByRole(
  renderer: ComponentTestRenderer,
  role: AccessibilityNode["role"],
  options: ComponentTestRoleQueryOptions = {},
): ComponentTestScreenMatch {
  const match = queryByRole(renderer, role, options);
  if (match !== null) return match;
  throw new Error(
    `screen: no ${role}${roleNameDescription(options.name)} accessibility node found`,
  );
}

export function queryByRole(
  renderer: ComponentTestRenderer,
  role: AccessibilityNode["role"],
  options: ComponentTestRoleQueryOptions = {},
): ComponentTestScreenMatch | null {
  const matcher = options.name === undefined ? null : textMatcher(options.name);
  const projections = new Map<string, string>(
    renderer.accessibility.textualProjection.map((projection) => [
      projection.nodeId,
      projection.text,
    ]),
  );
  const matches = renderer.accessibility.nodes.filter(
    (node) => node.role === role && (matcher === null || matchesText(node.name, matcher, true)),
  );
  if (matches.length === 0) return null;
  if (matches.length > 1) {
    throw new Error(
      `screen: ${matches.length} ${role}${roleNameDescription(options.name)} accessibility nodes found`,
    );
  }
  const node = matches[0];
  if (node === undefined) return null;
  return screenMatch(node, projections.get(node.id) ?? node.name);
}

function roleNameDescription(name: ComponentTestTextMatcher | undefined): string {
  return name === undefined ? "" : ` named ${matcherDescription(name)}`;
}

export function matcherDescription(value: ComponentTestTextMatcher): string {
  return typeof value === "string" ? JSON.stringify(value) : value.toString();
}

function textMatcher(value: ComponentTestTextMatcher): ComponentTestTextMatcher {
  return value;
}

function matchesText(value: string, matcher: ComponentTestTextMatcher, exact: boolean): boolean {
  if (typeof matcher === "string") return exact ? value === matcher : value.includes(matcher);
  const lastIndex = matcher.lastIndex;
  matcher.lastIndex = 0;
  const matched = matcher.test(value);
  matcher.lastIndex = lastIndex;
  return matched;
}

function screenMatch(node: AccessibilityNode | null, text: string): ComponentTestScreenMatch {
  return Object.freeze({
    name: node?.name ?? null,
    node,
    nodeId: node?.id ?? null,
    role: node?.role ?? null,
    text,
  });
}

function checkedWaitAttempts(value: number | undefined): number {
  const attempts = value ?? 20;
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 1_000) {
    throw new RangeError("screen: wait attempts must be an integer from 1 through 1000");
  }
  return attempts;
}

function toError(cause: unknown): Error {
  if (cause instanceof Error) return cause;
  return new Error(String(cause));
}
