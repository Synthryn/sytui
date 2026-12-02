import { invalidInput, isFiniteInteger, type ControllerResult } from "./shared.ts";
import type { TextInputMetricsCache } from "./text-input-metrics.ts";
import { type TextInputNavigationCache, visualLineRanges } from "./text-input-navigation.ts";
import {
  textInputCaretFor,
  textInputLayoutLines,
  type TextInputWrap,
} from "./text-input-layout.ts";
import {
  clampTextInputViewport,
  MAX_TEXT_INPUT_VIEWPORT_DIMENSION,
  revealTextInputCaret,
  isValidTextInputViewportSize,
  type TextInputCaret,
  type TextInputViewport,
  type TextInputViewportSize,
} from "./text-input-viewport.ts";
import type { TextInputSnapshot } from "./text-input.ts";
import { failure } from "../runtime/result.ts";

interface TextInputViewportContext {
  readonly snapshot: TextInputSnapshot;
  readonly viewport: TextInputViewport;
  readonly wrap: TextInputWrap;
  readonly navigation: TextInputNavigationCache;
  readonly metrics: TextInputMetricsCache;
  readonly active: (operation: string) => ControllerResult<true>;
  readonly setViewport: (viewport: TextInputViewport) => void;
  readonly commitState: (next: TextInputSnapshot) => ControllerResult<TextInputSnapshot>;
}

export function initialTextInputViewport(
  value: string,
  width: number,
  height: number,
  boundaries: readonly number[],
  widths: readonly number[],
  wrap: TextInputWrap,
  navigation: TextInputNavigationCache,
): Readonly<{ readonly caret: TextInputCaret; readonly viewport: TextInputViewport }> {
  const lines = textInputLayoutLines(value, boundaries, widths, width, wrap, navigation);
  const visualLines = wrap
    ? visualLineRanges(value, boundaries, widths, width, wrap === "word")
    : undefined;
  const caret = textInputCaretFor(
    value,
    boundaries,
    widths,
    value.length,
    lines,
    wrap,
    width,
    visualLines,
  );
  const revealed = revealTextInputCaret(
    Object.freeze({ topLine: 0, leftColumn: 0, width, height }),
    caret,
    lines.length,
    value,
    { boundaries, widths },
    lines,
  );
  return Object.freeze({
    caret,
    viewport: Object.freeze({ ...revealed, leftColumn: wrap ? 0 : revealed.leftColumn }),
  });
}

export function resizeTextInputViewport(
  context: TextInputViewportContext,
  width: number,
  height: number,
): ControllerResult<TextInputSnapshot> {
  const active = context.active("input.resize-viewport");
  if (!active.ok) return active;
  const size = { width, height } satisfies TextInputViewportSize;
  if (!isValidTextInputViewportSize(size)) {
    return failure(
      invalidInput(
        "input.resize-viewport",
        `${width},${height}`,
        `positive dimensions no larger than ${MAX_TEXT_INPUT_VIEWPORT_DIMENSION}`,
      ),
    );
  }
  const metrics = context.metrics.get(context.snapshot.value);
  const lines = textInputLayoutLines(
    context.snapshot.value,
    metrics.boundaries,
    metrics.widths,
    width,
    context.wrap,
    context.navigation,
  );
  const visualLines = context.wrap
    ? visualLineRanges(
        context.snapshot.value,
        metrics.boundaries,
        metrics.widths,
        width,
        context.wrap === "word",
      )
    : undefined;
  const caret = textInputCaretFor(
    context.snapshot.value,
    metrics.boundaries,
    metrics.widths,
    context.snapshot.cursor,
    lines,
    context.wrap,
    width,
    visualLines,
  );
  const revealed = revealTextInputCaret(
    Object.freeze({
      ...context.viewport,
      width,
      height,
      leftColumn: context.wrap ? 0 : context.viewport.leftColumn,
    }),
    caret,
    lines.length,
    context.snapshot.value,
    metrics,
    lines,
  );
  const viewport = Object.freeze({
    ...revealed,
    leftColumn: context.wrap ? 0 : revealed.leftColumn,
  });
  context.setViewport(viewport);
  return context.commitState(
    Object.freeze({
      ...context.snapshot,
      revision: context.snapshot.revision + 1n,
      caret,
      viewport,
    }),
  );
}

export function scrollTextInputViewport(
  context: TextInputViewportContext,
  topLine: number,
  leftColumn: number,
): ControllerResult<TextInputSnapshot> {
  const active = context.active("input.scroll-viewport");
  if (!active.ok) return active;
  if (
    !isFiniteInteger(topLine) ||
    topLine < 0 ||
    topLine > MAX_TEXT_INPUT_VIEWPORT_DIMENSION ||
    !isFiniteInteger(leftColumn) ||
    leftColumn < 0 ||
    leftColumn > MAX_TEXT_INPUT_VIEWPORT_DIMENSION
  ) {
    return failure(
      invalidInput(
        "input.scroll-viewport",
        `${topLine},${leftColumn}`,
        "non-negative integer viewport offsets",
      ),
    );
  }
  const viewport = clampTextInputViewport(
    context.viewport,
    textInputLayoutLines(
      context.snapshot.value,
      context.metrics.get(context.snapshot.value).boundaries,
      context.metrics.get(context.snapshot.value).widths,
      context.viewport.width,
      context.wrap,
      context.navigation,
    ).length,
    topLine,
    context.wrap ? 0 : leftColumn,
  );
  context.setViewport(viewport);
  return context.commitState(
    Object.freeze({ ...context.snapshot, revision: context.snapshot.revision + 1n, viewport }),
  );
}
