import { MAX_MARKDOWN_LABEL_LENGTH } from "./markdown-parser.ts";

export function assertMarkdownChunk(chunk: unknown): asserts chunk is string {
  if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
}

export function assertMarkdownSource(source: unknown): asserts source is string {
  if (typeof source !== "string") throw new TypeError("markdown source must be a string");
}

export function hasRichBlockSyntax(line: string): boolean {
  return (
    /^\s{0,3}(?:[-+*]|\d+[.)])\s+/u.test(line) ||
    /^\s{0,3}>/u.test(line) ||
    line.includes("|") ||
    /^(?:\s*[-*_]){3,}\s*$/u.test(line)
  );
}

export function headingSource(
  line: string,
): { readonly level: number; readonly source: string } | null {
  let level = 0;
  while (level < line.length && level < 6 && line[level] === "#") level += 1;
  if (level === 0 || line[level] !== " ") return null;
  const source = line.slice(level).trim();
  return source.length === 0 ? null : { level, source };
}

export function fenceLanguage(line: string): string | null {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith("```")) return null;
  return boundedText(trimmed.slice(3).trim(), MAX_MARKDOWN_LABEL_LENGTH);
}

export function boundedText(value: string, maximum: number): string {
  if (value.length <= maximum) return value;
  const result = value.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}
