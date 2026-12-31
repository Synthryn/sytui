import {
  ControllerBase,
  ControllerInputError,
  invalidInput,
  isFiniteInteger,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
  MAX_TEXT_LENGTH,
} from "./shared.ts";
import {
  isTextInputCommandBlocked,
  textInputBooleanOption,
  textInputDispatchResult,
} from "./text-input-dispatch.ts";
import {
  DEFAULT_TEXT_INPUT_WORD_POLICY,
  findWordBackward,
  findWordForward,
  lineIndexAt,
  moveVertically,
  moveVerticallyVisual,
  type VerticalCursor,
  TextInputNavigationCache,
  visualLineIndexAt,
  visualLineRanges,
  type TextInputWordPolicy,
} from "./text-input-navigation.ts";
import {
  isDelete,
  isMovement,
  textCommand,
  type DeleteKind,
  type MovementKind,
  type TextCommand,
  isVerticalMovement,
  verticalRows,
} from "./text-input-commands.ts";
import {
  snapshotComposition,
  TEXT_INPUT_CAPABILITIES,
  type TextInputCapabilities,
  type TextInputComposition,
} from "./text-input-composition.ts";
import {
  DEFAULT_TEXT_INPUT_VIEWPORT,
  MAX_TEXT_INPUT_VIEWPORT_DIMENSION,
  revealTextInputCaret,
  isValidTextInputViewportSize,
  type TextInputCaret,
  type TextInputViewport,
  type TextInputViewportSize,
} from "./text-input-viewport.ts";
import { textInputCaretFor, type TextInputWrap } from "./text-input-layout.ts";
import { sameTextInputState } from "./text-input-state.ts";
import {
  initialTextInputViewport,
  resizeTextInputViewport,
  scrollTextInputViewport,
} from "./text-input-viewport-operations.ts";
import {
  TextInputHistory,
  textHistoryState,
  type ActiveTextInputComposition,
  type TextHistory,
} from "./text-input-history.ts";
import { TextInputMetricsCache } from "./text-input-metrics.ts";
import type { UnicodeProfileId } from "../core/unicode-profile.ts";
import {
  cursorBoundary,
  floorGraphemeBoundary,
  nextBoundary,
  previousBoundary,
} from "./text-input-graphemes.ts";
import {
  applyTextInputComposition,
  type TextInputCompositionContext,
  type TextInputCompositionKind,
} from "./text-input-composition-operations.ts";
import {
  copyTextInput,
  cutTextInput,
  deleteTextInputRange,
  deletionRange,
  insertTextInput,
  pasteTextInput,
  selectTextInputLineAt,
  selectTextInputWordAt,
  setTextInputSelection,
  setTextInputReadOnly,
  setTextInputValue,
  type TextInputEditContext,
} from "./text-input-edit-operations.ts";
import { dispatchTextInputPointer, type TextInputPointerOrigin } from "./text-input-pointer.ts";
import { success, failure } from "../runtime/result.ts";

export interface TextInputSnapshot extends ControllerSnapshot {
  readonly kind: "text-input";
  readonly value: string;
  readonly cursor: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectedText: string;
  readonly focused: boolean;
  readonly disabled: boolean;
  readonly readOnly: boolean;
  readonly wrap: boolean;
  readonly wordWrap: boolean;
  readonly maxLength: number;
  readonly wordPolicy: TextInputWordPolicy;
  readonly caret: TextInputCaret;
  readonly viewport: TextInputViewport;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly composition: TextInputComposition | null;
  readonly capabilities: TextInputCapabilities;
}

export interface TextInputControllerOptions {
  readonly value?: string;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly multiline?: boolean;
  /** Defaults to `multiline`. */
  readonly wrap?: boolean;
  /** When wrapping, move a word that would straddle the row end to the next row. */
  readonly wordWrap?: boolean;
  readonly maxLength?: number;
  readonly viewport?: TextInputViewportSize;
  readonly maxHistory?: number;
  readonly maxHistoryBytes?: number;
  readonly wordPolicy?: TextInputWordPolicy;
  readonly unicodeProfile?: UnicodeProfileId;
  /** The value is shown as one bullet per grapheme and never leaves through copy or cut. */
  readonly masked?: boolean;
}

export type TextInputClipboardWriter = (text: string) => boolean | undefined;

type TextInputFocusCommand = Readonly<{
  readonly kind: "focus" | "blur";
  readonly commandId: string;
}>;
type TextInputCompositionCommand =
  | Readonly<{
      readonly kind: "composition-start" | "composition-end";
      readonly commandId: string;
      readonly text?: string;
      readonly compositionCursor?: number;
      readonly compositionSelectionStart?: number;
      readonly compositionSelectionEnd?: number;
    }>
  | Readonly<{
      readonly kind: "composition-update";
      readonly commandId: string;
      readonly text: string;
      readonly compositionCursor?: number;
      readonly compositionSelectionStart?: number;
      readonly compositionSelectionEnd?: number;
    }>
  | Readonly<{ readonly kind: "composition-cancel"; readonly commandId: string }>;

function isTextInputFocusCommand(command: TextCommand): command is TextInputFocusCommand {
  return command.kind === "focus" || command.kind === "blur";
}

function isTextInputCompositionCommand(
  command: TextCommand,
): command is TextInputCompositionCommand {
  return (
    command.kind === "composition-start" ||
    command.kind === "composition-update" ||
    command.kind === "composition-end" ||
    command.kind === "composition-cancel"
  );
}

export class TextInputController extends ControllerBase<TextInputSnapshot> {
  #metrics: TextInputMetricsCache;
  #navigation: TextInputNavigationCache;
  #anchor = 0;
  #preferredColumn: number | undefined;
  /** Where Home put the caret, until it moves or the text changes. */
  #rowStartOffset: number | undefined;
  #history: TextInputHistory;
  #viewport: TextInputViewport;
  readonly #wrap: TextInputWrap;
  readonly #multiline: boolean;
  #composition: ActiveTextInputComposition | null = null;
  #pointerOrigin: TextInputPointerOrigin | undefined;
  #pointerDragging = false;
  readonly #wordPolicy: TextInputWordPolicy;
  #historySnapshot = (): TextHistory =>
    textHistoryState(
      this.snapshot.value,
      this.snapshot.cursor,
      this.#anchor,
      this.snapshot.focused,
      this.#viewport,
    );

  constructor(options: TextInputControllerOptions = {}) {
    if (options === null || typeof options !== "object" || Array.isArray(options)) {
      throw new ControllerInputError("input options must be an object");
    }
    const maxLength = options.maxLength ?? MAX_TEXT_LENGTH;
    if (!isFiniteInteger(maxLength) || maxLength < 1 || maxLength > MAX_TEXT_LENGTH) {
      throw new ControllerInputError(`maxLength must be between 1 and ${MAX_TEXT_LENGTH}`);
    }
    const viewportSize = options.viewport ?? DEFAULT_TEXT_INPUT_VIEWPORT;
    if (!isValidTextInputViewportSize(viewportSize)) {
      throw new ControllerInputError(
        `viewport width and height must be between 1 and ${MAX_TEXT_INPUT_VIEWPORT_DIMENSION}`,
      );
    }
    const history = new TextInputHistory(options.maxHistory, options.maxHistoryBytes);
    const wordPolicy = options.wordPolicy ?? DEFAULT_TEXT_INPUT_WORD_POLICY;
    if (wordPolicy !== "unicode" && wordPolicy !== "whitespace") {
      throw new ControllerInputError("wordPolicy must be unicode or whitespace");
    }
    const value = options.value ?? "";
    const disabled = textInputBooleanOption(options.disabled, "disabled");
    const readOnly = textInputBooleanOption(options.readOnly, "readOnly");
    const multiline = textInputBooleanOption(options.multiline, "multiline");
    const wrapped =
      options.wrap === undefined ? multiline : textInputBooleanOption(options.wrap, "wrap");
    const wordWrap = textInputBooleanOption(options.wordWrap, "wordWrap") && wrapped;
    const wrap: TextInputWrap = wordWrap ? "word" : wrapped;
    if (typeof value !== "string") throw new ControllerInputError("initial text must be a string");
    if (value.length > maxLength) throw new ControllerInputError("initial text exceeds maxLength");
    if (!value.isWellFormed()) {
      throw new ControllerInputError("initial text must be well-formed UTF-16 text");
    }
    const cursor = value.length;
    const metricsCache = new TextInputMetricsCache(options.unicodeProfile, options.masked === true);
    const metrics = metricsCache.get(value);
    const navigation = new TextInputNavigationCache();
    const initial = initialTextInputViewport(
      metricsCache.layoutText(value),
      viewportSize.width,
      viewportSize.height,
      metrics.boundaries,
      metrics.widths,
      wrap,
      navigation,
    );
    const { caret, viewport } = initial;
    super(
      Object.freeze({
        kind: "text-input" as const,
        revision: 0n,
        status: "active" as const,
        value,
        cursor,
        selectionStart: cursor,
        selectionEnd: cursor,
        selectedText: "",
        focused: false,
        disabled,
        readOnly,
        wrap: wrapped,
        wordWrap,
        maxLength,
        wordPolicy,
        caret,
        viewport,
        canUndo: false,
        canRedo: false,
        composition: null,
        capabilities: TEXT_INPUT_CAPABILITIES,
      }),
    );
    this.#wordPolicy = wordPolicy;
    this.#navigation = navigation;
    this.#viewport = viewport;
    this.#history = history;
    this.#metrics = metricsCache;
    this.#wrap = wrap;
    this.#multiline = multiline;
    this.#anchor = cursor;
  }
  get masked(): boolean {
    return this.#metrics.masked;
  }
  /**
   * Hides or shows the value; caret, selection and focus stay. The undo steps go: words typed in
   * the open are steps of their own, and a hidden value must not come back into view by an undo.
   */
  setMasked(masked: boolean): void {
    if (masked === this.masked) return;
    this.#metrics = this.#metrics.withMasked(masked);
    this.#history.clear();
    this.#preferredColumn = undefined;
    // The lines and columns scrolled past are those of the other text.
    this.#viewport = Object.freeze({ ...this.#viewport, topLine: 0, leftColumn: 0 });
    const { value, cursor, focused } = this.snapshot;
    this.commitState(this.textState(value, cursor, this.#anchor, focused));
  }
  setValue(value: string): ControllerResult<TextInputSnapshot> {
    return setTextInputValue(this.editContext(), value);
  }
  /**
   * Takes the value the application set, which ends a composition. `past` says what undo is left:
   * one more step, the steps there are, or none.
   */
  replaceValue(value: string, past: "record" | "keep" | "clear"): void {
    if (past === "clear") this.#history.clear();
    if (this.#composition !== null) this.composition("composition-cancel");
    setTextInputValue(this.editContext(), value, past === "record");
  }
  setReadOnly(readOnly: boolean): ControllerResult<TextInputSnapshot> {
    return setTextInputReadOnly(this.editContext(), readOnly);
  }
  setSelection(start: number, end: number): ControllerResult<TextInputSnapshot> {
    return setTextInputSelection(this.editContext(), start, end);
  }
  setCaret(offset: number): ControllerResult<TextInputSnapshot> {
    return this.setSelection(offset, offset);
  }
  /** At a soft wrap: the caret is at the lower row's start, not the upper row's end. */
  get caretStartsRow(): boolean {
    return this.#rowStartOffset === this.snapshot.cursor;
  }
  selectWordAt(offset: number): ControllerResult<TextInputSnapshot> {
    return selectTextInputWordAt(this.editContext(), offset);
  }
  selectLineAt(offset: number): ControllerResult<TextInputSnapshot> {
    return selectTextInputLineAt(this.editContext(), offset);
  }

  paste(text: string): ControllerResult<TextInputSnapshot> {
    return pasteTextInput(this.editContext(), text);
  }
  copy(): ControllerResult<string> {
    return copyTextInput(this.editContext());
  }
  cut(writer: TextInputClipboardWriter): ControllerResult<TextInputSnapshot> {
    if (this.masked) return { ok: true, value: this.snapshot };
    return cutTextInput(this.editContext(), writer);
  }
  startComposition(
    text?: string,
    cursor?: number,
    selectionStart?: number,
    selectionEnd?: number,
  ): ControllerResult<TextInputSnapshot> {
    return this.composition("composition-start", text, cursor, selectionStart, selectionEnd);
  }
  updateComposition(
    text: string,
    cursor?: number,
    selectionStart?: number,
    selectionEnd?: number,
  ): ControllerResult<TextInputSnapshot> {
    return this.composition("composition-update", text, cursor, selectionStart, selectionEnd);
  }
  endComposition(
    text?: string,
    cursor?: number,
    selectionStart?: number,
    selectionEnd?: number,
  ): ControllerResult<TextInputSnapshot> {
    return this.composition("composition-end", text, cursor, selectionStart, selectionEnd);
  }
  cancelComposition(): ControllerResult<TextInputSnapshot> {
    return this.composition("composition-cancel");
  }
  resizeViewport(width: number, height: number): ControllerResult<TextInputSnapshot> {
    return resizeTextInputViewport(this.viewportContext(), width, height);
  }

  scrollViewport(
    topLine: number,
    leftColumn = this.snapshot.viewport.leftColumn,
  ): ControllerResult<TextInputSnapshot> {
    return scrollTextInputViewport(this.viewportContext(), topLine, leftColumn);
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
    const active = this.active("input.dispatch");
    if (!active.ok) return active;
    if (input.kind === "pointer" && input.phase !== undefined) {
      return dispatchTextInputPointer(
        {
          snapshot: this.snapshot,
          navigation: this.#navigation,
          metrics: this.#metrics,
          lines: this.layoutLines(this.snapshot.value),
          wordPolicy: this.#wordPolicy,
          anchor: this.#anchor,
          pointerOrigin: this.#pointerOrigin,
          pointerDragging: this.#pointerDragging,
          setPointerOrigin: (origin) => {
            this.#pointerOrigin = origin;
          },
          setPointerDragging: (dragging) => {
            this.#pointerDragging = dragging;
          },
          setAnchor: (anchor) => {
            this.#history.endRun();
            this.#anchor = anchor;
          },
          setPreferredColumn: (column) => {
            this.#preferredColumn = column;
          },
          setRowStart: (offset) => {
            this.#rowStartOffset = offset;
          },
          commitState: (next) => this.commitState(next),
          textState: (value, cursor, anchor, focused) =>
            this.textState(value, cursor, anchor, focused),
        },
        input,
      );
    }
    const command = textCommand(input);
    if (!command.ok) return command;
    const before = this.snapshot;

    if (isTextInputFocusCommand(command.value)) {
      return this.dispatchFocusCommand(command.value, before);
    }
    if (isTextInputCompositionCommand(command.value)) {
      if (
        isTextInputCommandBlocked(
          command.value.kind,
          this.snapshot.disabled,
          this.snapshot.readOnly,
        )
      )
        return textInputDispatchResult(command.value.commandId, before, before);
      return this.dispatchCompositionCommand(command.value, before);
    }
    if (this.#composition !== null) {
      return failure(
        invalidInput(
          "input.dispatch",
          command.value.kind,
          "composition update, end, or cancel while composing",
        ),
      );
    }
    if (
      isTextInputCommandBlocked(command.value.kind, this.snapshot.disabled, this.snapshot.readOnly)
    ) {
      return textInputDispatchResult(command.value.commandId, before, before);
    }
    if (command.value.kind === "insert" || command.value.kind === "paste") {
      const inserted =
        command.value.kind === "paste"
          ? this.paste(command.value.text)
          : insertTextInput(this.editContext(), command.value.text);
      if (!inserted.ok) return inserted;
      return textInputDispatchResult(command.value.commandId, before, inserted.value);
    }
    if (command.value.kind === "undo" || command.value.kind === "redo") {
      const next = command.value.kind === "undo" ? this.undo() : this.redo();
      if (!next.ok) return next;
      return textInputDispatchResult(command.value.commandId, before, next.value);
    }
    if (command.value.kind === "select-all" || command.value.kind === "clear-selection") {
      const next = this.selection(command.value.kind);
      if (!next.ok) return next;
      return textInputDispatchResult(command.value.commandId, before, next.value);
    }
    if ("extend" in command.value && isMovement(command.value.kind)) {
      const next = this.move(command.value.kind, command.value.extend);
      if (!next.ok) return next;
      return textInputDispatchResult(command.value.commandId, before, next.value);
    }
    if (!isDelete(command.value.kind)) {
      return failure(invalidInput("input.command", command.value.kind, "an editing command"));
    }
    const next = this.delete(command.value.kind);
    if (!next.ok) return next;
    return textInputDispatchResult(command.value.commandId, before, next.value);
  }

  private dispatchFocusCommand(
    command: TextInputFocusCommand,
    before: TextInputSnapshot,
  ): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
    const focused = command.kind === "focus";
    this.#history.endRun();
    if (focused && this.snapshot.disabled) {
      return textInputDispatchResult(command.commandId, before, before);
    }
    if (!focused) {
      this.#pointerDragging = false;
      this.#pointerOrigin = undefined;
    }
    const next =
      focused || this.#composition === null
        ? this.commitState(Object.freeze({ ...before, revision: this.nextRevision(), focused }))
        : this.composition(
            "composition-cancel",
            undefined,
            undefined,
            undefined,
            undefined,
            "input.blur",
            false,
          );
    if (!next.ok) return next;
    const blurred =
      focused || !next.value.focused
        ? next
        : this.commitState(
            Object.freeze({ ...next.value, revision: this.nextRevision(), focused: false }),
          );
    if (!blurred.ok) return blurred;
    return textInputDispatchResult(command.commandId, before, blurred.value);
  }

  private dispatchCompositionCommand(
    command: TextInputCompositionCommand,
    before: TextInputSnapshot,
  ): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
    const composition = command.kind === "composition-cancel" ? undefined : command;
    const next = this.composition(
      command.kind,
      composition?.text,
      composition?.compositionCursor,
      composition?.compositionSelectionStart,
      composition?.compositionSelectionEnd,
    );
    if (!next.ok) return next;
    return textInputDispatchResult(command.commandId, before, next.value);
  }

  private move(kind: MovementKind, extend: boolean): ControllerResult<TextInputSnapshot> {
    this.#history.endRun();
    const { cursor, selectionStart, selectionEnd, value } = this.snapshot;
    const hasSelection = selectionStart !== selectionEnd;
    // Home and End name a place, so they go there; the arrows only leave the selection.
    const named =
      kind === "home" || kind === "end" || kind === "document-home" || kind === "document-end";
    if (!extend && hasSelection && !named) {
      const collapseToStart =
        kind === "left" || kind === "word-left" || kind === "up" || kind === "page-up";
      const target = collapseToStart ? selectionStart : selectionEnd;
      this.#anchor = target;
      this.#preferredColumn = undefined;
      return this.commitState(this.textState(value, target, target, true));
    }

    const boundaries = this.#metrics.get(value).boundaries;
    const text = this.#metrics.layoutText(value);
    if (!isVerticalMovement(kind)) this.#preferredColumn = undefined;
    let target = cursor;
    // Left, Right and Home onto a wrap offset mean the lower row; Up and Down say which row they took.
    let startsRow = kind === "home" || kind === "left" || kind === "right";
    if (kind === "left") target = previousBoundary(boundaries, cursor);
    else if (kind === "right") target = nextBoundary(boundaries, cursor);
    else if (kind === "word-left")
      target = findWordBackward(text, cursor, this.#navigation.words(text), this.#wordPolicy);
    else if (kind === "word-right")
      target = findWordForward(text, cursor, this.#navigation.words(text), this.#wordPolicy);
    else if (kind === "home" || kind === "end") {
      const lines = this.layoutLines(value);
      const line =
        lines[
          this.#wrap
            ? visualLineIndexAt(this.visualRows(value), cursor, this.caretStartsRow)
            : lineIndexAt(lines, cursor)
        ];
      if (line !== undefined) {
        target = kind === "home" ? line.start : floorGraphemeBoundary(boundaries, line.end);
      }
    } else if (kind === "document-home") {
      target = 0;
    } else if (kind === "document-end") {
      target = value.length;
    } else {
      const delta = verticalRows(kind, this.#viewport.height);
      const moved = this.verticalMove(delta, value, cursor);
      // As in a textarea, a move past the first or last line goes to that end of the text.
      target = moved.past && this.#multiline ? (delta < 0 ? 0 : value.length) : moved.cursor;
      this.#preferredColumn = moved.column;
      startsRow = moved.startsRow;
    }
    const anchor = extend ? this.#anchor : target;
    if (!extend) this.#anchor = target;
    return this.commitState(
      this.textState(value, target, anchor, true, boundaries, undefined, true, startsRow),
    );
  }

  private verticalMove(
    delta: number,
    value: string,
    cursor: number,
  ): VerticalCursor & { readonly startsRow: boolean } {
    const { boundaries, widths } = this.#metrics.get(value);
    const column = this.#preferredColumn;
    if (!this.#wrap) {
      const lines = this.layoutLines(value);
      return { ...moveVertically(lines, boundaries, cursor, delta, column), startsRow: false };
    }
    return moveVerticallyVisual(
      this.visualRows(value),
      boundaries,
      widths,
      cursor,
      delta,
      column,
      this.#metrics.layoutText(value),
      this.#viewport.width,
      this.caretStartsRow,
    );
  }

  private delete(kind: DeleteKind): ControllerResult<TextInputSnapshot> {
    const { selectionStart, selectionEnd, value } = this.snapshot;
    const boundaries = this.#metrics.get(value).boundaries;
    const { start, end } = deletionRange(kind, this.snapshot, boundaries, {
      metrics: this.#metrics,
      navigation: this.#navigation,
      wordPolicy: this.#wordPolicy,
    });
    if (start === end) return success(this.snapshot);
    // Only a single character taken at the caret joins a run of deletes.
    const run =
      selectionStart === selectionEnd && (kind === "delete-backward" || kind === "delete-forward")
        ? kind
        : undefined;
    return deleteTextInputRange(this.editContext(), start, end, run);
  }

  private selection(kind: "select-all" | "clear-selection"): ControllerResult<TextInputSnapshot> {
    const { value, cursor } = this.snapshot;
    const target = kind === "select-all" ? value.length : cursor;
    const anchor = kind === "select-all" ? 0 : target;
    this.#anchor = anchor;
    this.#preferredColumn = undefined;
    return this.commitState(this.textState(value, target, anchor, true));
  }

  private editContext(): TextInputEditContext {
    return {
      snapshot: this.snapshot,
      metrics: this.#metrics,
      navigation: this.#navigation,
      wordPolicy: this.#wordPolicy,
      compositionActive: this.#composition !== null,
      history: this.#history,
      historySnapshot: this.#historySnapshot,
      active: (operation) => this.active(operation),
      setAnchor: (anchor) => {
        this.#anchor = anchor;
      },
      setPreferredColumn: (column) => {
        this.#preferredColumn = column;
      },
      commitState: (next) => this.commitState(next),
      textState: (value, cursor, anchor, focused, boundaries) =>
        this.textState(value, cursor, anchor, focused, boundaries),
    };
  }

  private composition(
    kind: TextInputCompositionKind,
    text?: string,
    compositionCursor?: number,
    compositionSelectionStart?: number,
    compositionSelectionEnd?: number,
    operation = `input.${kind}`,
    focusOverride?: boolean,
  ): ControllerResult<TextInputSnapshot> {
    const active = this.active(operation);
    if (!active.ok) return active;
    if (isTextInputCommandBlocked(kind, this.snapshot.disabled, this.snapshot.readOnly)) {
      return success(this.snapshot);
    }
    return applyTextInputComposition(
      this.compositionContext(),
      kind,
      text,
      compositionCursor,
      compositionSelectionStart,
      compositionSelectionEnd,
      operation,
      focusOverride,
    );
  }

  private compositionContext(): TextInputCompositionContext {
    return {
      getSnapshot: () => this.snapshot,
      getComposition: () => this.#composition,
      getAnchor: () => this.#anchor,
      getViewport: () => this.#viewport,
      setComposition: (composition) => {
        this.#composition = composition;
      },
      setAnchor: (anchor) => {
        this.#anchor = anchor;
      },
      setViewport: (viewport) => {
        this.#viewport = viewport;
      },
      setPreferredColumn: (column) => {
        this.#preferredColumn = column;
      },
      metrics: this.#metrics,
      history: this.#history,
      historySnapshot: this.#historySnapshot,
      nextRevision: () => this.nextRevision(),
      commitState: (next) => this.commitState(next),
      textState: (value, cursor, anchor, focused, boundaries, composition, revealCaret) =>
        this.textState(value, cursor, anchor, focused, boundaries, composition, revealCaret),
    };
  }

  undo(): ControllerResult<TextInputSnapshot> {
    if (this.snapshot.disabled || this.snapshot.readOnly) return success(this.snapshot);
    return this.#history.undo(this.#historySnapshot(), this.snapshot, (state) =>
      this.restoreHistory(state),
    );
  }

  redo(): ControllerResult<TextInputSnapshot> {
    if (this.snapshot.disabled || this.snapshot.readOnly) return success(this.snapshot);
    return this.#history.redo(this.#historySnapshot(), this.snapshot, (state) =>
      this.restoreHistory(state),
    );
  }

  private restoreHistory(state: TextHistory): ControllerResult<TextInputSnapshot> {
    this.#preferredColumn = undefined;
    this.#viewport = state.viewport;
    const boundaries = this.#metrics.get(state.value).boundaries;
    return this.commitState(
      this.textState(
        state.value,
        state.cursor,
        state.anchor,
        state.focused,
        boundaries,
        null,
        false,
      ),
    );
  }

  private textState(
    value: string,
    cursor: number,
    anchor: number,
    focused: boolean,
    boundaries = this.#metrics.get(value).boundaries,
    composition: TextInputComposition | null = snapshotComposition(this.#composition),
    revealCaret = true,
    startsRow = false,
  ): TextInputSnapshot {
    const normalizedCursor = cursorBoundary(boundaries, cursor);
    const normalizedAnchor = cursorBoundary(boundaries, anchor);
    this.#rowStartOffset = startsRow ? normalizedCursor : undefined;
    const selectionStart = Math.min(normalizedAnchor, normalizedCursor);
    const selectionEnd = Math.max(normalizedAnchor, normalizedCursor);
    const metrics = this.#metrics.get(value);
    const rows = this.#wrap ? this.visualRows(value, metrics) : undefined;
    const text = this.#metrics.layoutText(value);
    const lines = rows ?? this.#navigation.lines(text);
    const caret = textInputCaretFor(
      text,
      boundaries,
      metrics.widths,
      normalizedCursor,
      lines,
      this.#viewport.width,
      rows,
      startsRow,
    );
    if (revealCaret) {
      const revealed = revealTextInputCaret(
        Object.freeze({
          ...this.#viewport,
          leftColumn: this.#wrap ? 0 : this.#viewport.leftColumn,
        }),
        caret,
        lines.length,
        metrics,
        lines,
      );
      this.#viewport = Object.freeze({
        ...revealed,
        leftColumn: this.#wrap ? 0 : revealed.leftColumn,
      });
    }
    this.#anchor = normalizedAnchor;
    this.#metrics.set(value, { boundaries, widths: metrics.widths });
    return Object.freeze({
      ...this.snapshot,
      revision: this.nextRevision(),
      value,
      cursor: normalizedCursor,
      selectionStart,
      selectionEnd,
      selectedText: this.masked ? "" : value.slice(selectionStart, selectionEnd),
      focused,
      caret,
      viewport: this.#viewport,
      canUndo: this.#history.canUndo,
      canRedo: this.#history.canRedo,
      composition,
      capabilities: TEXT_INPUT_CAPABILITIES,
    });
  }

  private visualRows = (value: string, metrics = this.#metrics.get(value)) =>
    visualLineRanges(
      this.#metrics.layoutText(value),
      metrics.boundaries,
      metrics.widths,
      this.#viewport.width,
      this.#wrap === "word",
    );

  private layoutLines = (value: string, metrics = this.#metrics.get(value)) =>
    this.#wrap
      ? this.visualRows(value, metrics)
      : this.#navigation.lines(this.#metrics.layoutText(value));

  private viewportContext() {
    return {
      snapshot: this.snapshot,
      viewport: this.#viewport,
      wrap: this.#wrap,
      navigation: this.#navigation,
      metrics: this.#metrics,
      active: (operation: string) => this.active(operation),
      setViewport: (viewport: TextInputViewport) => (this.#viewport = viewport),
      commitState: (next: TextInputSnapshot) => this.commitState(next),
    };
  }

  private commitState(next: TextInputSnapshot): ControllerResult<TextInputSnapshot> {
    if (sameTextInputState(this.snapshot, next)) return success(this.snapshot);
    return this.commit(next);
  }
}
