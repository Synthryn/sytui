import {
  ScrollArea as NativeScrollArea,
  Text as NativeText,
  type StyleClassName,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";

import { graphemeMetrics } from "@sytui/controllers";
import {
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
} from "./component-helpers.ts";
import { actionBindings, applyPartStyle, cleanProps, scopedView } from "./component-utils.ts";
import { mergeUIClassName } from "./theme.ts";
import { codeLineStyle, copyBinding, mergeCodeBindings } from "./code-block-style.ts";
import {
  CODE_TRUNCATION_MARKER,
  MAX_CODE_BLOCK_LINES,
  MAX_CODE_BLOCK_SOURCE_LENGTH,
  MAX_CODE_BLOCK_TOKENS,
  MAX_CODE_TOKEN_LENGTH,
  type CodeBlockPartStyles,
  type CodeBlockProps,
  type CodeToken,
} from "./code-block-types.ts";
import {
  appendToken,
  boundedText,
  highlightCodeLine,
  isCodeHighlighterLimitError,
  plainCodeTokens,
} from "./code-block-highlight.ts";

export function renderCodeBlock(props: CodeBlockProps & { readonly columns: number }): UIElement {
  const model = prepareCodeBlock(props);
  return NativeScrollArea(
    cleanProps({
      ...model.rest,
      className: model.rootClassName,
      children:
        model.children === undefined ? model.lineChildren : [...model.lineChildren, model.children],
      label: model.label,
      offsetColumn: model.offsetColumn,
      offsetRow: model.offsetRow,
      bindings: model.bindings,
      style: mergeInteraction(
        mergeLayout(model.rootStyle, {
          direction: "column",
          width: fraction(1),
          overflow: model.rootStyle?.layout?.overflow ?? "scroll",
          overflowX: model.rootStyle?.layout?.overflowX ?? (model.wrap ? "clip" : "scroll"),
          overflowY: model.rootStyle?.layout?.overflowY ?? "scroll",
        }),
        { disabled: model.disabled, focusable: model.rootStyle?.interaction?.focusable ?? true },
      ),
      semantics: model.semantics,
    }),
  );
}

function prepareCodeBlock(props: CodeBlockProps & { readonly columns: number }): PreparedCodeBlock {
  const {
    children,
    code,
    language,
    label: sourceLabel,
    maxLines,
    columns,
    wrap = false,
    lineNumberStart = 1,
    linePrefix = "",
    showLineNumbers = false,
    selectable = true,
    focusCommandId = "code-block.focus",
    copyCommandId = "code-block.copy",
    offsetColumn = 0,
    offsetRow = 0,
    partStyles,
    truncated,
    highlighter,
    noColor = false,
    bindings: sourceBindings,
    ...rest
  } = props;
  const normalizedLanguage = boundedLabel(language ?? "");
  const label = codeLabel(sourceLabel, normalizedLanguage);
  const source = boundedSource(code);
  const sourceTruncated = truncated === true || source.length < code.length;
  const limit = boundedLineLimit(maxLines);
  const lineWindow = splitCodeLines(source, limit);
  const lines = lineWindow.lines;
  const linesTruncated = lineWindow.truncated;
  const visible = visibleCodeLines(lines, limit, sourceTruncated, linesTruncated);

  const projection = materializeCodeLines(visible, normalizedLanguage, highlighter, noColor, {
    columns,
    lineNumberStart: boundedLineNumberStart(lineNumberStart),
    linePrefix: boundedText(linePrefix, MAX_CODE_TOKEN_LENGTH),
    lineCount: lines.length,
    maxLines: limit,
    ownerId: rest.id,
    partStyles,
    selectable,
    showLineNumbers,
    wrap,
  });
  const lineChildren = codeBlockChildren(
    projection.children,
    sourceTruncated || linesTruncated || projection.truncated,
  );
  const semanticValue = boundedText(source, 65_536);
  const description = codeDescription(normalizedLanguage, sourceTruncated || linesTruncated);
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const disabled = codeBlockDisabled(rootStyle, rest.semantics);
  const ownBindings = [
    ...actionBindings(focusCommandId, `focus ${label}`, disabled, ["Enter"]),
    ...copyBinding(copyCommandId, label, disabled),
  ];
  const bindings = mergeCodeBindings(
    disabled ? disableBindings(sourceBindings) : sourceBindings,
    ownBindings,
  );
  const rootClassName = mergeUIClassName(rest.className, partStyles?.root?.className);
  return {
    bindings,
    children,
    disabled,
    label,
    lineChildren,
    offsetColumn: boundedOffset(offsetColumn),
    offsetRow: boundedOffset(offsetRow),
    rootClassName,
    rootStyle,
    rest,
    semantics: {
      ...rest.semantics,
      role: "region",
      name: rest.semantics?.name ?? label,
      ...(description === undefined ? {} : { description }),
      value: rest.semantics?.value ?? semanticValue,
    },
    wrap,
  };
}

interface PreparedCodeBlock {
  readonly bindings: readonly UIActionBinding[];
  readonly children: UICommonProps["children"];
  readonly disabled: boolean;
  readonly label: string;
  readonly lineChildren: readonly UIElement[];
  readonly offsetColumn: number;
  readonly offsetRow: number;
  readonly rootClassName: StyleClassName | undefined;
  readonly rootStyle: UICommonProps["style"];
  readonly rest: Readonly<Record<string, unknown>>;
  readonly semantics: UICommonProps["semantics"];
  readonly wrap: boolean;
}

function codeBlockChildren(
  children: readonly UIElement[],
  truncated: boolean,
): readonly UIElement[] {
  if (!truncated) return Object.freeze([...children]);
  return Object.freeze([
    ...children,
    NativeText({
      text: CODE_TRUNCATION_MARKER,
      semantics: {
        role: "status",
        name: "code truncation",
        value: CODE_TRUNCATION_MARKER,
        live: "polite",
      },
    }),
  ]);
}

interface CodeLineProjection {
  readonly children: readonly UIElement[];
  readonly truncated: boolean;
}

interface CodeLineOptions {
  readonly columns: number;
  readonly lineCount: number;
  readonly linePrefix: string;
  readonly lineNumberStart: number;
  readonly maxLines: number;
  readonly ownerId: UIKey | undefined;
  readonly partStyles: CodeBlockPartStyles | undefined;
  readonly selectable: boolean;
  readonly showLineNumbers: boolean;
  readonly wrap: boolean;
}

function materializeCodeLines(
  lines: readonly string[],
  language: string,
  highlighter: CodeBlockProps["highlighter"],
  noColor: boolean,
  options: CodeLineOptions,
): CodeLineProjection {
  const lineChildren: UIElement[] = [];
  let remainingTokens = MAX_CODE_BLOCK_TOKENS;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (line === undefined || remainingTokens === 0)
      return { children: Object.freeze(lineChildren), truncated: true };
    try {
      const tokens = highlightCodeLine(
        line,
        language,
        highlighter,
        options.lineNumberStart - 1 + lineIndex,
        remainingTokens,
      );
      remainingTokens -= tokens.length;
      const wrapped = options.wrap
        ? wrapCodeTokens(tokens, codeWidth(options, lines.length))
        : [tokens];
      for (let chunkIndex = 0; chunkIndex < wrapped.length; chunkIndex += 1) {
        if (lineChildren.length >= options.maxLines) {
          return { children: Object.freeze(lineChildren), truncated: true };
        }
        const chunk = wrapped[chunkIndex];
        if (chunk === undefined) continue;
        lineChildren.push(
          codeLine(
            chunk,
            lineIndex,
            options.lineNumberStart + lineIndex,
            chunkIndex > 0,
            chunkIndex,
            noColor,
            options,
          ),
        );
      }
    } catch (cause: unknown) {
      if (!isCodeHighlighterLimitError(cause)) throw cause;
      // A provider can exhaust the aggregate budget before its line is
      // admitted. Keep the source visible, but retain the same per-token bound
      // as the normal admission path instead of leaking one oversized child.
      const wrapped = options.wrap
        ? wrapCodeTokens(plainCodeTokens(line), codeWidth(options, lines.length))
        : [plainCodeTokens(line)];
      for (let chunkIndex = 0; chunkIndex < wrapped.length; chunkIndex += 1) {
        if (lineChildren.length >= options.maxLines) break;
        const chunk = wrapped[chunkIndex];
        if (chunk !== undefined) {
          lineChildren.push(
            codeLine(
              chunk,
              lineIndex,
              options.lineNumberStart + lineIndex,
              chunkIndex > 0,
              chunkIndex,
              noColor,
              options,
            ),
          );
        }
      }
      return { children: Object.freeze(lineChildren), truncated: true };
    }
  }
  return { children: Object.freeze(lineChildren), truncated: false };
}

function codeLine(
  tokens: readonly CodeToken[],
  lineIndex: number,
  lineNumber: number,
  continuation: boolean,
  chunkIndex: number,
  noColor: boolean,
  options: CodeLineOptions,
): UIElement {
  const lineNumberText =
    lineNumberGutter(options) > 0
      ? `${String(lineNumber).padStart(lineNumberWidth(options, lineIndex), " ")} `
      : undefined;
  const children: UIElement[] = [];
  if (lineNumberText !== undefined) {
    const lineNumberElement = NativeText({
      text: lineNumberText,
      selectable: false,
      ...(noColor ? {} : { className: "fg-muted" as const }),
    });
    children.push(applyPartStyle(lineNumberElement, options.partStyles?.lineNumber));
  }
  if (options.linePrefix.length > 0) {
    const prefixElement = NativeText({
      text: options.linePrefix,
      selectable: options.selectable,
      ...(noColor ? {} : { className: effectiveTokenClassName({ kind: "plain", text: "" }) }),
    });
    children.push(applyPartStyle(prefixElement, options.partStyles?.token));
  }
  children.push(
    ...tokens.map((token) => {
      const tokenElement = NativeText({
        text: token.text,
        selectable: options.selectable,
        ...(noColor ? {} : { className: effectiveTokenClassName(token) }),
      });
      return applyPartStyle(tokenElement, options.partStyles?.token);
    }),
  );
  const line = scopedView(
    cleanProps({
      children,
      label: continuation ? `line ${String(lineNumber)} continued` : `line ${String(lineNumber)}`,
      style: mergeUIStyle(codeLineStyle(options.wrap), options.partStyles?.line?.style),
      className: options.partStyles?.line?.className,
    }),
    options.ownerId,
    "code-line",
    `${String(lineIndex)}:${String(chunkIndex)}`,
    lineIndex,
  );
  return line;
}

const CODE_TOKEN_CLASS_NAMES: Readonly<Record<CodeToken["kind"], StyleClassName>> = Object.freeze({
  plain: "fg-text",
  comment: "fg-muted",
  keyword: "fg-accent bold",
  string: "fg-success",
  number: "fg-warning",
  operator: "fg-accent",
  punctuation: "fg-muted",
  function: "fg-text underline",
});

function tokenClassName(kind: CodeToken["kind"]): StyleClassName {
  return CODE_TOKEN_CLASS_NAMES[kind];
}

function effectiveTokenClassName(token: CodeToken): StyleClassName {
  if (token.className !== undefined) return token.className;
  return tokenClassName(token.kind);
}

function boundedSource(value: string): string {
  return boundedText(value, MAX_CODE_BLOCK_SOURCE_LENGTH);
}

function codeLabel(sourceLabel: string | undefined, language: string): string {
  if (sourceLabel !== undefined) return boundedLabel(sourceLabel);
  return boundedLabel(language.length === 0 ? "code block" : `${language} code`, "code block");
}

function visibleCodeLines(
  lines: readonly string[],
  limit: number,
  sourceTruncated: boolean,
  linesTruncated: boolean,
): string[] {
  const visible = lines.slice(
    0,
    sourceTruncated || linesTruncated ? Math.max(0, limit - 1) : limit,
  );
  if (visible.length === 0 && !sourceTruncated && !linesTruncated) visible.push("");
  return visible;
}

function codeDescription(language: string, truncated: boolean): string | undefined {
  if (language.length > 0) return language;
  return truncated ? CODE_TRUNCATION_MARKER : undefined;
}

interface CodeLineWindow {
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

/**
 * Read only the rows the surface can admit. `String#split` would allocate one
 * entry for every newline before the line budget could discard the tail.
 */
function splitCodeLines(source: string, limit: number): CodeLineWindow {
  const lines: string[] = [];
  let start = 0;
  while (lines.length < limit) {
    const newline = source.indexOf("\n", start);
    if (newline < 0) {
      lines.push(source.slice(start));
      return { lines: Object.freeze(lines), truncated: false };
    }
    lines.push(source.slice(start, newline));
    start = newline + 1;
  }
  return { lines: Object.freeze(lines), truncated: true };
}

function boundedLabel(value: string, fallback = "code block"): string {
  const bounded = boundedText(value.trim(), 4_096);
  return bounded.length === 0 ? fallback : bounded;
}

function boundedLineLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return MAX_CODE_BLOCK_LINES;
  return Math.max(1, Math.min(MAX_CODE_BLOCK_LINES, Math.floor(value)));
}

function boundedLineNumberStart(value: number): number {
  if (!Number.isSafeInteger(value)) return 1;
  return Math.max(1, Math.min(1_000_000_000, value));
}

export function boundedColumns(value: number): number {
  if (!Number.isFinite(value)) return 80;
  return Math.max(1, Math.min(32_768, Math.floor(value)));
}

function boundedOffset(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_CODE_BLOCK_SOURCE_LENGTH, Math.floor(value)));
}

function codeBlockDisabled(
  style: UICommonProps["style"],
  semantics: UICommonProps["semantics"],
): boolean {
  return style?.interaction?.disabled === true || semantics?.state?.disabled === true;
}

function lineNumberWidth(options: CodeLineOptions, lineIndex: number): number {
  return String(options.lineNumberStart + lineIndex).length;
}

function lineNumberGutter(options: CodeLineOptions): number {
  if (!options.showLineNumbers) return 0;
  const width = lineNumberWidth(options, Math.max(0, options.lineCount - 1));
  return boundedColumns(options.columns) > width + 1 ? width + 1 : 0;
}

function codeWidth(options: CodeLineOptions, lineCount: number): number {
  const columns = boundedColumns(options.columns);
  const gutter = lineNumberGutter({ ...options, lineCount });
  const prefix = graphemeMetrics(options.linePrefix).widths.reduce(
    (total, width) => total + width,
    0,
  );
  return Math.max(1, columns - gutter - prefix);
}

function wrapCodeTokens(
  tokens: readonly CodeToken[],
  width: number,
): readonly (readonly CodeToken[])[] {
  const rows: CodeToken[][] = [[]];
  let rowWidth = 0;
  for (const token of tokens) {
    if (token.text.length === 0) continue;
    const metrics = graphemeMetrics(token.text);
    for (let index = 0; index < metrics.widths.length; index += 1) {
      const start = metrics.boundaries[index] ?? token.text.length;
      const end = metrics.boundaries[index + 1] ?? token.text.length;
      const text = token.text.slice(start, end);
      const clusterWidth = metrics.widths[index] ?? 1;
      if (rows.at(-1)?.length !== 0 && rowWidth + clusterWidth > width) {
        rows.push([]);
        rowWidth = 0;
      }
      const row = rows.at(-1);
      if (row === undefined) continue;
      appendToken(row, { ...token, text }, MAX_CODE_BLOCK_TOKENS);
      rowWidth += clusterWidth;
    }
  }
  if (rows.length === 1 && rows[0]?.length === 0) return Object.freeze([Object.freeze([])]);
  return Object.freeze(rows.map((row) => Object.freeze(row)));
}
