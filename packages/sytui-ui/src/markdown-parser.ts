/**
 * Bounded Markdown parser used by the terminal projector.
 *
 * This is deliberately a small, renderer-neutral wrapper rather than an HTML
 * parser. Unsupported constructs remain text, while admitted structures carry
 * only data that the UI package can project safely.
 */

export const MAX_MARKDOWN_SOURCE_LENGTH = 262_144;
export const MAX_MARKDOWN_BLOCKS = 4_096;
export const MAX_MARKDOWN_INLINE_NODES = 256;
export const MAX_CODE_BLOCK_LINES = 4_096;
export const MAX_MARKDOWN_LABEL_LENGTH = 4_096;
export const MARKDOWN_TRUNCATION_MARKER = "markdown: content truncated";

const MAX_MARKDOWN_TABLE_COLUMNS = 64;
const MAX_MARKDOWN_TABLE_ROWS = 512;
const MAX_MARKDOWN_LIST_ITEMS = 4_096;
const markdownCodeLineStarts = new WeakMap<object, number>();

export type MarkdownBlock =
  | Readonly<{
      readonly kind: "code";
      readonly language?: string;
      readonly source: string;
      readonly truncated?: boolean;
    }>
  | Readonly<{ readonly kind: "heading"; readonly level: number; readonly source: string }>
  | Readonly<{ readonly kind: "paragraph"; readonly source: string }>
  | Readonly<{ readonly kind: "quote"; readonly source: string }>
  | Readonly<{
      readonly kind: "list";
      readonly ordered: boolean;
      /** First marker value retained for bounded row-window slices. */
      readonly start?: number;
      readonly items: readonly MarkdownListItem[];
    }>
  | Readonly<{
      readonly kind: "table";
      readonly columns: readonly string[];
      readonly rows: readonly MarkdownTableRow[];
    }>
  | Readonly<{ readonly kind: "thematic" }>
  | Readonly<{ readonly kind: "notice"; readonly source: string }>;

export interface MarkdownListItem {
  readonly source: string;
  readonly checked?: boolean;
}

export interface MarkdownTableRow {
  readonly cells: readonly string[];
}

export interface MarkdownParseResult {
  readonly blocks: readonly MarkdownBlock[];
  readonly truncated: boolean;
}

export function markdownCodeLineStart(
  block: Extract<MarkdownBlock, { readonly kind: "code" }>,
): number {
  return markdownCodeLineStarts.get(block) ?? 0;
}

export function setMarkdownCodeLineStart(
  block: Extract<MarkdownBlock, { readonly kind: "code" }>,
  lineStart: number,
): void {
  markdownCodeLineStarts.set(block, lineStart);
}

/** Parse a bounded Markdown source into data-only blocks for the UI projector. */
export function parseMarkdown(source: string, sourceTruncated = false): MarkdownParseResult {
  const bounded = boundedText(source, MAX_MARKDOWN_SOURCE_LENGTH);
  const inputTruncated = sourceTruncated || bounded.length < source.length;
  if (bounded.length === 0) {
    return Object.freeze({
      blocks: withTruncationNotice([], inputTruncated),
      truncated: inputTruncated,
    });
  }
  const lineWindow = splitLines(bounded, MAX_MARKDOWN_BLOCKS + MAX_CODE_BLOCK_LINES + 2);
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  let truncated = inputTruncated || lineWindow.truncated;
  while (index < lineWindow.lines.length && blocks.length < MAX_MARKDOWN_BLOCKS) {
    const line = lineWindow.lines[index] ?? "";
    if (line.trim().length === 0) {
      index += 1;
      continue;
    }
    const fence = fenceLanguage(line);
    if (fence !== null) {
      const parsed = parseCodeBlock(lineWindow.lines, index, fence);
      blocks.push(parsed.block);
      index = parsed.nextIndex;
      truncated ||= parsed.truncated;
      continue;
    }
    const table = parseTable(lineWindow.lines, index);
    if (table !== null) {
      blocks.push(table.block);
      index = table.nextIndex;
      truncated ||= table.truncated;
      continue;
    }
    const list = parseList(lineWindow.lines, index);
    if (list !== null) {
      blocks.push(list.block);
      index = list.nextIndex;
      truncated ||= list.truncated;
      continue;
    }
    const quote = parseQuote(lineWindow.lines, index);
    if (quote !== null) {
      blocks.push(quote.block);
      index = quote.nextIndex;
      continue;
    }
    index += 1;
    const heading = headingSource(line);
    if (heading !== null) {
      blocks.push(Object.freeze({ kind: "heading", ...heading }));
      continue;
    }
    if (isThematicBreak(line)) {
      blocks.push(Object.freeze({ kind: "thematic" }));
      continue;
    }
    blocks.push(Object.freeze({ kind: "paragraph", source: line }));
  }
  if (index < lineWindow.lines.length) truncated = true;
  return Object.freeze({
    blocks: withTruncationNotice(blocks, truncated),
    truncated,
  });
}

interface LineWindow {
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

function splitLines(source: string, limit: number): LineWindow {
  const lines: string[] = [];
  let start = 0;
  while (lines.length < limit) {
    const newline = source.indexOf("\n", start);
    if (newline < 0) {
      lines.push(source.slice(start));
      return Object.freeze({ lines: Object.freeze(lines), truncated: false });
    }
    lines.push(source.slice(start, newline));
    start = newline + 1;
  }
  return Object.freeze({ lines: Object.freeze(lines), truncated: true });
}

function parseCodeBlock(
  lines: readonly string[],
  start: number,
  language: string,
): { readonly block: MarkdownBlock; readonly nextIndex: number; readonly truncated: boolean } {
  const source: string[] = [];
  let lineIndex = start + 1;
  let truncated = false;
  while (lineIndex < lines.length) {
    const line = lines[lineIndex] ?? "";
    if (line.trimStart().startsWith("```")) {
      lineIndex += 1;
      break;
    }
    if (source.length < MAX_CODE_BLOCK_LINES) source.push(line);
    else {
      truncated = true;
    }
    lineIndex += 1;
  }
  const block = Object.freeze({
    kind: "code" as const,
    ...(language.length === 0 ? {} : { language }),
    source: source.join("\n"),
    ...(truncated ? { truncated: true } : {}),
  });
  markdownCodeLineStarts.set(block, start + 1);
  return {
    block,
    nextIndex: lineIndex,
    truncated,
  };
}

function parseTable(
  lines: readonly string[],
  start: number,
): {
  readonly block: Extract<MarkdownBlock, { readonly kind: "table" }>;
  readonly nextIndex: number;
  readonly truncated: boolean;
} | null {
  const header = parseTableRow(lines[start] ?? "");
  const divider = parseTableRow(lines[start + 1] ?? "");
  if (header === null || divider === null || !isTableDivider(divider.cells)) return null;
  if (header.cells.length < 1) return null;
  const columns = header.cells
    .slice(0, MAX_MARKDOWN_TABLE_COLUMNS)
    .map((cell) => boundedText(cell));
  const rows: MarkdownTableRow[] = [];
  let lineIndex = start + 2;
  let truncated = false;
  while (lineIndex < lines.length) {
    const row = parseTableRow(lines[lineIndex] ?? "");
    if (row === null) break;
    if (rows.length < MAX_MARKDOWN_TABLE_ROWS) {
      rows.push(
        Object.freeze({
          cells: Object.freeze(normalizeTableCells(row.cells, columns.length)),
        }),
      );
    } else {
      truncated = true;
    }
    lineIndex += 1;
  }
  const tableRows = Object.freeze(rows);
  return {
    block: Object.freeze({
      kind: "table",
      columns: Object.freeze(columns),
      rows: tableRows,
    }),
    nextIndex: lineIndex,
    truncated,
  };
}

function parseTableRow(line: string): MarkdownTableRow | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  const cells: string[] = [];
  let value = "";
  let escaped = false;
  for (const character of trimmed) {
    if (escaped) {
      value += character;
      escaped = false;
    } else if (character === "\\") {
      escaped = true;
    } else if (character === "|") {
      cells.push(value.trim());
      value = "";
    } else {
      value += character;
    }
  }
  if (escaped) value += "\\";
  cells.push(value.trim());
  if (trimmed.startsWith("|")) cells.shift();
  if (trimmed.endsWith("|")) cells.pop();
  if (cells.length === 0 || cells.length > MAX_MARKDOWN_TABLE_COLUMNS) return null;
  return Object.freeze({ cells: Object.freeze(cells.map((cell) => boundedText(cell))) });
}

function isTableDivider(cells: readonly string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/u.test(cell));
}

function normalizeTableCells(cells: readonly string[], count: number): readonly string[] {
  const normalized = cells.slice(0, count);
  while (normalized.length < count) normalized.push("");
  return normalized;
}

interface ListMarker {
  readonly ordered: boolean;
  readonly content: string;
  readonly number?: number;
}

function parseList(
  lines: readonly string[],
  start: number,
): {
  readonly block: Extract<MarkdownBlock, { readonly kind: "list" }>;
  readonly nextIndex: number;
  readonly truncated: boolean;
} | null {
  const first = listMarker(lines[start] ?? "");
  if (first === null) return null;
  const items: MarkdownListItem[] = [];
  let index = start;
  let truncated = false;
  while (index < lines.length && items.length < MAX_MARKDOWN_LIST_ITEMS) {
    const marker = listMarker(lines[index] ?? "");
    if (marker === null || marker.ordered !== first.ordered) break;
    let content = marker.content;
    index += 1;
    while (index < lines.length) {
      const continuation = lines[index] ?? "";
      if (listMarker(continuation) !== null || continuation.trim().length === 0) break;
      if (!/^\s{2,}/u.test(continuation)) break;
      content += ` ${continuation.trim()}`;
      index += 1;
    }
    const checked = taskCheck(content);
    items.push(
      Object.freeze({
        source: boundedText(checked.source),
        ...(checked.checked === undefined ? {} : { checked: checked.checked }),
      }),
    );
  }
  if (index < lines.length && listMarker(lines[index] ?? "") !== null) truncated = true;
  return {
    block: Object.freeze({
      kind: "list",
      ordered: first.ordered,
      ...(first.number === undefined ? {} : { start: first.number }),
      items: Object.freeze(items),
    }),
    nextIndex: index,
    truncated,
  };
}

function listMarker(line: string): ListMarker | null {
  const match = /^(\s{0,3})([-+*]|\d+[.)])\s+(.+)$/u.exec(line);
  if (match === null) return null;
  const marker = match[2] ?? "";
  const ordered = /^\d/u.test(marker);
  const number = ordered ? Number.parseInt(marker, 10) : undefined;
  return Object.freeze({
    ordered,
    content: match[3] ?? "",
    ...(number === undefined || !Number.isSafeInteger(number) ? {} : { number }),
  });
}

function taskCheck(source: string): { readonly source: string; readonly checked?: boolean } {
  const match = /^\[([ xX])\]\s+(.*)$/u.exec(source);
  if (match === null) return { source };
  return { source: match[2] ?? "", checked: (match[1] ?? "").toLowerCase() === "x" };
}

function parseQuote(
  lines: readonly string[],
  start: number,
): {
  readonly block: Extract<MarkdownBlock, { readonly kind: "quote" }>;
  readonly nextIndex: number;
} | null {
  if (!/^\s{0,3}>/u.test(lines[start] ?? "")) return null;
  const source: string[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const match = /^\s{0,3}> ?(.*)$/u.exec(line);
    if (match === null) break;
    source.push(match[1] ?? "");
    index += 1;
  }
  return {
    block: Object.freeze({ kind: "quote", source: boundedText(source.join("\n")) }),
    nextIndex: index,
  };
}

function headingSource(line: string): { readonly level: number; readonly source: string } | null {
  let level = 0;
  while (level < line.length && level < 6 && line[level] === "#") level += 1;
  if (level === 0 || line[level] !== " ") return null;
  const source = boundedText(line.slice(level).trim());
  return source.length === 0 ? null : { level, source };
}

function isThematicBreak(line: string): boolean {
  const compact = line.replace(/\s/gu, "");
  return (
    /^(?:\*\s*){3,}$/u.test(compact) ||
    /^(?:-\s*){3,}$/u.test(compact) ||
    /^(?:_\s*){3,}$/u.test(compact)
  );
}

function fenceLanguage(line: string): string | null {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith("```")) return null;
  return boundedText(trimmed.slice(3).trim(), MAX_MARKDOWN_LABEL_LENGTH);
}

function withTruncationNotice(
  blocks: readonly MarkdownBlock[],
  truncated: boolean,
): readonly MarkdownBlock[] {
  if (!truncated) return Object.freeze([...blocks]);
  const last = blocks.at(-1);
  if (last?.kind === "code" && last.truncated === true) return Object.freeze([...blocks]);
  return Object.freeze([
    ...blocks.slice(0, Math.max(0, MAX_MARKDOWN_BLOCKS - 1)),
    Object.freeze({ kind: "notice" as const, source: MARKDOWN_TRUNCATION_MARKER }),
  ]);
}

function boundedText(value: string, maximum = MAX_MARKDOWN_SOURCE_LENGTH): string {
  if (value.length <= maximum) return value;
  const result = value.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}
