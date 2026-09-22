import {
  ControllerBase,
  ControllerInputError,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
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
  TextInputNavigationCache,
  visualLineIndexAt,
  type TextInputWordPolicy,
} from "./text-input-navigation.ts";
import {
  isDelete,
  isMovement,
  isWellFormedUtf16,
  textCommand,
  type DeleteKind,
  type MovementKind,
  type TextCommand,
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
import { textInputCaretFor, textInputVisualLines } from "./text-input-layout.ts";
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
import { TextInputMetricsCache, type UnicodeProfileId } from "./text-input-metrics.ts";
import {
  ceilingGraphemeBoundary,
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
  insertTextInput,
  pasteTextInput,
  selectTextInputLineAt,
  selectTextInputWordAt,
  setTextInputSelection,
  setTextInputReadOnly,
  setTextInputValue,
  type TextInputEditContext,
} from "./text-input-edit-operations.ts";
import { dispatchTextInputPointer } from "./text-input-pointer.ts";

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
  /** Whether logical lines are soft-wrapped to the viewport width. */
  readonly wrap: boolean;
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
  /** Opt into multiline surface metadata; defaults to single-line. */
  readonly multiline?: boolean;
  /** Soft-wrap logical lines; defaults to `multiline`. */
  readonly wrap?: boolean;
  readonly maxLength?: number;
  readonly viewport?: TextInputViewportSize;
  readonly maxHistory?: number;
  readonly maxHistoryBytes?: number;
  readonly wordPolicy?: TextInputWordPolicy;
  /** Unicode cell-width profile used for wrapping and caret geometry. */
  readonly unicodeProfile?: UnicodeProfileId;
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

export { MAX_TEXT_INPUT_HISTORY, MAX_TEXT_INPUT_HISTORY_BYTES } from "./text-input-history.ts";

export class TextInputController extends ControllerBase<TextInputSnapshot> {
  #metrics: TextInputMetricsCache;
  #navigation: TextInputNavigationCache;
  #anchor = 0;
  #preferredColumn: number | undefined;
  #history: TextInputHistory;
  #viewport: TextInputViewport;
  readonly #wrap: boolean;
  #composition: ActiveTextInputComposition | null = null;
  #pointerAnchor: number | undefined;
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
    const wrap =
      options.wrap === undefined ? multiline : textInputBooleanOption(options.wrap, "wrap");
    if (typeof value !== "string") throw new ControllerInputError("initial text must be a string");
    if (value.length > maxLength) throw new ControllerInputError("initial text exceeds maxLength");
    if (!isWellFormedUtf16(value)) {
      throw new ControllerInputError("initial text must be well-formed UTF-16 text");
    }
    const cursor = value.length;
    const metricsCache = new TextInputMetricsCache(options.unicodeProfile);
    const metrics = metricsCache.get(value);
    const navigation = new TextInputNavigationCache();
    const initial = initialTextInputViewport(
      value,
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
        wrap,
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
    this.#anchor = cursor;
  }
  setValue(value: string): ControllerResult<TextInputSnapshot> {
    return setTextInputValue(this.editContext(), value);
  }
  setReadOnly(readOnly: boolean): ControllerResult<TextInputSnapshot> {
    return setTextInputReadOnly(this.editContext(), readOnly);
  }
  setSelection(start: number, end: number): ControllerResult<TextInputSnapshot> {
    return setTextInputSelection(this.editContext(), start, end);
  }
  /** Move the caret to a validated grapheme boundary without selecting text. */
  setCaret(offset: number): ControllerResult<TextInputSnapshot> {
    return this.setSelection(offset, offset);
  }
  /** Select the Unicode-aware word (or whitespace token) at a grapheme boundary. */
  selectWordAt(offset: number): ControllerResult<TextInputSnapshot> {
    return selectTextInputWordAt(this.editContext(), offset);
  }
  /** Select the logical line containing a validated grapheme boundary. */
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
    return cutTextInput(this.editContext(), writer);
  }
  startComposition(
    text?: string,
    cursor?: number,
    selectionStart?: number,
    selectionEnd?: number,
  ): ControllerResult<TextInputSnapshot> {
    return this.composition(
      "composition-start",
      text,
      cursor,
      selectionStart,
      selectionEnd,
      "input.composition-start",
    );
  }
  updateComposition(
    text: string,
    cursor?: number,
    selectionStart?: number,
    selectionEnd?: number,
  ): ControllerResult<TextInputSnapshot> {
    return this.composition(
      "composition-update",
      text,
      cursor,
      selectionStart,
      selectionEnd,
      "input.composition-update",
    );
  }
  endComposition(
    text?: string,
    cursor?: number,
    selectionStart?: number,
    selectionEnd?: number,
  ): ControllerResult<TextInputSnapshot> {
    return this.composition(
      "composition-end",
      text,
      cursor,
      selectionStart,
      selectionEnd,
      "input.composition-end",
    );
  }
  cancelComposition(): ControllerResult<TextInputSnapshot> {
    return this.composition(
      "composition-cancel",
      undefined,
      undefined,
      undefined,
      undefined,
      "input.composition-cancel",
    );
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
          disabled: this.snapshot.disabled,
          navigation: this.#navigation,
          metrics: this.#metrics,
          lines: this.layoutLines(this.snapshot.value),
          wordPolicy: this.#wordPolicy,
          anchor: this.#anchor,
          pointerAnchor: this.#pointerAnchor,
          pointerDragging: this.#pointerDragging,
          setPointerAnchor: (anchor) => {
            this.#pointerAnchor = anchor;
          },
          setPointerDragging: (dragging) => {
            this.#pointerDragging = dragging;
          },
          setAnchor: (anchor) => {
            this.#anchor = anchor;
          },
          setPreferredColumn: (column) => {
            this.#preferredColumn = column;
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
          : this.insert(command.value.text, "input.insert");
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
    if (focused && this.snapshot.disabled) {
      return textInputDispatchResult(command.commandId, before, before);
    }
    if (!focused) {
      this.#pointerDragging = false;
      this.#pointerAnchor = undefined;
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

  private insert(text: string, operation = "input.insert"): ControllerResult<TextInputSnapshot> {
    return insertTextInput(this.editContext(), text, operation);
  }

  private move(kind: MovementKind, extend: boolean): ControllerResult<TextInputSnapshot> {
    const { cursor, selectionStart, selectionEnd, value } = this.snapshot;
    const hasSelection = selectionStart !== selectionEnd;
    if (!extend && hasSelection) {
      const collapseToStart =
        kind === "left" ||
        kind === "word-left" ||
        kind === "home" ||
        kind === "document-home" ||
        kind === "up";
      const target = collapseToStart ? selectionStart : selectionEnd;
      this.#anchor = target;
      this.#preferredColumn = undefined;
      return this.commitState(this.textState(value, target, target, true));
    }

    const boundaries = this.#metrics.get(value).boundaries;
    if (kind !== "up" && kind !== "down") this.#preferredColumn = undefined;
    let target = cursor;
    if (kind === "left") target = previousBoundary(boundaries, cursor);
    else if (kind === "right") target = nextBoundary(boundaries, cursor);
    else if (kind === "word-left")
      target = findWordBackward(value, cursor, this.#navigation.words(value), this.#wordPolicy);
    else if (kind === "word-right")
      target = findWordForward(value, cursor, this.#navigation.words(value), this.#wordPolicy);
    else if (kind === "home" || kind === "end") {
      const lines = this.layoutLines(value);
      const line =
        lines[
          this.#wrap
            ? visualLineIndexAt(
                textInputVisualLines(
                  value,
                  this.#metrics.get(value).boundaries,
                  this.#metrics.get(value).widths,
                  this.#viewport.width,
                ),
                cursor,
              )
            : lineIndexAt(lines, cursor)
        ];
      if (line !== undefined) {
        target = kind === "home" ? line.start : floorGraphemeBoundary(boundaries, line.end);
      }
      this.#preferredColumn = undefined;
    } else if (kind === "document-home") {
      target = 0;
      this.#preferredColumn = undefined;
    } else if (kind === "document-end") {
      target = value.length;
      this.#preferredColumn = undefined;
    } else {
      const lines = this.layoutLines(value);
      const vertical = this.#wrap
        ? moveVerticallyVisual(
            textInputVisualLines(
              value,
              this.#metrics.get(value).boundaries,
              this.#metrics.get(value).widths,
              this.#viewport.width,
            ),
            boundaries,
            this.#metrics.get(value).widths,
            cursor,
            kind === "up" ? -1 : 1,
            this.#preferredColumn,
            value,
            this.#viewport.width,
          )
        : moveVertically(lines, boundaries, cursor, kind === "up" ? -1 : 1, this.#preferredColumn);
      target = vertical.cursor;
      this.#preferredColumn = vertical.column;
    }

    const anchor = extend ? this.#anchor : target;
    if (!extend) this.#anchor = target;
    return this.commitState(this.textState(value, target, anchor, true, boundaries));
  }

  private delete(kind: DeleteKind): ControllerResult<TextInputSnapshot> {
    const { cursor, selectionStart, selectionEnd, value } = this.snapshot;
    let start = selectionStart;
    let end = selectionEnd;
    const boundaries = this.#metrics.get(value).boundaries;
    if (start === end) {
      if (kind === "delete-backward") start = previousBoundary(boundaries, cursor);
      else if (kind === "delete-forward") end = nextBoundary(boundaries, cursor);
      else if (kind === "delete-word-backward") {
        start = findWordBackward(value, cursor, this.#navigation.words(value), this.#wordPolicy);
      } else if (kind === "delete-word-forward") {
        end = findWordForward(value, cursor, this.#navigation.words(value), this.#wordPolicy);
      } else {
        const lines = this.#navigation.lines(value);
        const line = lines[lineIndexAt(lines, cursor)];
        if (line !== undefined) {
          if (kind === "delete-line-backward") start = line.start;
          else end = line.end;
        }
      }
    }
    start = floorGraphemeBoundary(boundaries, start);
    end =
      kind === "delete-line-forward"
        ? floorGraphemeBoundary(boundaries, end)
        : ceilingGraphemeBoundary(boundaries, end);
    if (start === end) return success(this.snapshot);
    return this.deleteRange(start, end);
  }

  private deleteRange(start: number, end: number): ControllerResult<TextInputSnapshot> {
    return deleteTextInputRange(this.editContext(), start, end);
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
      disabled: this.snapshot.disabled,
      readOnly: this.snapshot.readOnly,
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
    text: string | undefined,
    compositionCursor: number | undefined,
    compositionSelectionStart: number | undefined,
    compositionSelectionEnd: number | undefined,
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
  ): TextInputSnapshot {
    const normalizedCursor = cursorBoundary(boundaries, cursor);
    const normalizedAnchor = cursorBoundary(boundaries, anchor);
    const selectionStart = Math.min(normalizedAnchor, normalizedCursor);
    const selectionEnd = Math.max(normalizedAnchor, normalizedCursor);
    const metrics = this.#metrics.get(value);
    const lines = this.layoutLines(value, metrics);
    const caret = textInputCaretFor(
      value,
      boundaries,
      metrics.widths,
      normalizedCursor,
      lines,
      this.#wrap,
      this.#viewport.width,
      this.#wrap
        ? textInputVisualLines(value, metrics.boundaries, metrics.widths, this.#viewport.width)
        : undefined,
    );
    if (revealCaret) {
      const revealed = revealTextInputCaret(
        Object.freeze({
          ...this.#viewport,
          leftColumn: this.#wrap ? 0 : this.#viewport.leftColumn,
        }),
        caret,
        lines.length,
        value,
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
      selectedText: value.slice(selectionStart, selectionEnd),
      focused,
      caret,
      viewport: this.#viewport,
      canUndo: this.#history.canUndo,
      canRedo: this.#history.canRedo,
      composition,
      capabilities: TEXT_INPUT_CAPABILITIES,
    });
  }

  private layoutLines = (value: string, metrics = this.#metrics.get(value)) =>
    this.#wrap
      ? textInputVisualLines(value, metrics.boundaries, metrics.widths, this.#viewport.width)
      : this.#navigation.lines(value);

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
