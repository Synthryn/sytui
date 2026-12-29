import { Buffer } from "node:buffer";

import {
  HIGHLIGHT_CLASSES,
  HIGHLIGHT_MAX_BYTES,
  HIGHLIGHT_MAX_WINDOW_LINES,
  MARKDOWN_MAX_BYTES,
  type HighlightClass,
  type HighlightRequest,
  type HighlightResult,
  type HighlightToken,
  type MarkdownNode,
  type MarkdownNodeKind,
  type MarkupProvider,
} from "../jsx/index.ts";

import { invalidNativeArtifact } from "./native-loader-error.ts";
import { isRecord, isUint32 } from "../runtime/guards.ts";

const MAX_DEPTH = 256;

const NODE_KINDS: ReadonlySet<unknown> = new Set<MarkdownNodeKind>([
  "text",
  "inlineCode",
  "emphasis",
  "strong",
  "strikethrough",
  "link",
  "image",
  "softBreak",
  "hardBreak",
  "paragraph",
  "heading",
  "blockQuote",
  "codeBlock",
  "list",
  "item",
  "thematicBreak",
  "table",
  "tableRow",
  "tableCell",
  "footnote",
]);
const TOKEN_CLASSES: ReadonlySet<unknown> = new Set<HighlightClass>(HIGHLIGHT_CLASSES);

function isNodeKind(value: unknown): value is MarkdownNodeKind {
  return NODE_KINDS.has(value);
}

function isHighlightClass(value: unknown): value is HighlightClass {
  return TOKEN_CLASSES.has(value);
}

type NativeCall = (...args: readonly unknown[]) => unknown;

/** Unvalidated: results are checked before they reach a renderer. */
export interface NativeMarkupExports {
  readonly markdownParse: NativeCall;
  readonly highlightCode: NativeCall;
  readonly diffText: NativeCall;
  readonly imageError?: NativeCall;
}

/** Admits each request before it crosses the boundary and re-validates the result against it. */
export function nativeMarkupProvider(
  exports: NativeMarkupExports,
  artifactPath: string,
): MarkupProvider {
  const invalid = (message: string): Error => invalidNativeArtifact(message, artifactPath);
  const { imageError } = exports;
  return Object.freeze({
    ...(imageError === undefined
      ? {}
      : {
          imageError(data: Uint8Array): string | undefined {
            const reason = imageError(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
            if (reason === null || reason === undefined) return undefined;
            if (typeof reason !== "string") {
              throw invalid("the artifact returned an invalid image check");
            }
            return reason;
          },
        }),
    parseMarkdown(source: string): readonly MarkdownNode[] {
      const wellFormed = admitText(source, "markdown source", MARKDOWN_MAX_BYTES);
      const output = exports.markdownParse({ source: wellFormed });
      if (!Array.isArray(output)) throw invalid("the artifact returned an invalid markdown tree");
      let cursor = 0;
      return (output as readonly unknown[]).map((raw): MarkdownNode => {
        const node = checkedNode(raw, 0, invalid);
        if (node.start < cursor || node.end < node.start || node.end > source.length) {
          throw invalid("the artifact returned markdown blocks outside the source");
        }
        cursor = node.end;
        return node;
      });
    },
    diff(oldText: string, newText: string): string {
      const output = exports.diffText({
        old: admitText(oldText, "diff old text", HIGHLIGHT_MAX_BYTES),
        new: admitText(newText, "diff new text", HIGHLIGHT_MAX_BYTES),
      });
      if (typeof output !== "string") throw invalid("the artifact returned an invalid diff");
      return output;
    },
    highlight(request: HighlightRequest): HighlightResult {
      const { language, code, firstLine, lineLimit, parseBudget } = request;
      if (typeof language !== "string") throw new TypeError("highlight language must be a string");
      const source = admitText(code, "highlight code", HIGHLIGHT_MAX_BYTES);
      if (!isUint32(firstLine)) throw new RangeError("highlight firstLine must be a uint32");
      if (!isUint32(lineLimit) || lineLimit < 1 || lineLimit > HIGHLIGHT_MAX_WINDOW_LINES) {
        throw new RangeError(
          `highlight lineLimit must be 1..=${String(HIGHLIGHT_MAX_WINDOW_LINES)}`,
        );
      }
      if (!isUint32(parseBudget)) throw new RangeError("highlight parseBudget must be a uint32");
      const output = exports.highlightCode({
        language,
        code: source,
        firstLine,
        lineLimit,
        parseBudget,
      });
      return checkedHighlight(output, firstLine, lineLimit, invalid);
    },
  });
}

/** A lone surrogate (an emoji cut by a string slice) is drawn as U+FFFD, at the same UTF-16 offsets. */
function admitText(text: unknown, label: string, maxBytes: number): string {
  if (typeof text !== "string") throw new TypeError(`${label} must be a string`);
  const wellFormed = text.toWellFormed();
  const bytes = Buffer.byteLength(wellFormed);
  if (bytes > maxBytes) {
    throw new RangeError(
      `${label} is ${String(bytes)} bytes; the native limit is ${String(maxBytes)}`,
    );
  }
  return wellFormed;
}

function checkedNode(
  raw: unknown,
  depth: number,
  invalid: (message: string) => Error,
): MarkdownNode {
  if (depth > MAX_DEPTH) throw invalid("the artifact returned a markdown tree that is too deep");
  if (!isRecord(raw)) throw invalid("the artifact returned an invalid markdown node");
  // The artifact omits a field left at its default; a present one must have its type.
  const { kind } = raw;
  const text = raw.text ?? "";
  const info = raw.info ?? "";
  const level = raw.level ?? 0;
  const flag = raw.flag ?? false;
  const start = raw.start ?? 0;
  const end = raw.end ?? 0;
  const children = raw.children ?? [];
  if (
    !isNodeKind(kind) ||
    typeof text !== "string" ||
    typeof info !== "string" ||
    !isUint32(level) ||
    typeof flag !== "boolean" ||
    !isUint32(start) ||
    !isUint32(end) ||
    !Array.isArray(children)
  ) {
    throw invalid("the artifact returned an invalid markdown node");
  }
  const nested = (children as readonly unknown[]).map((child) =>
    checkedNode(child, depth + 1, invalid),
  );
  return { kind, text, info, level, flag, start, end, children: nested };
}

function checkedHighlight(
  output: unknown,
  firstLine: number,
  lineLimit: number,
  invalid: (message: string) => Error,
): HighlightResult {
  if (!isRecord(output) || !Array.isArray(output.lines)) {
    throw invalid("the artifact returned an invalid highlight window");
  }
  const { language, totalLines, complete } = output;
  if (typeof language !== "string" || !isUint32(totalLines) || typeof complete !== "boolean") {
    throw invalid("the artifact returned an invalid highlight window");
  }
  const rawLines = output.lines as readonly unknown[];
  const expected = Math.min(lineLimit, Math.max(0, totalLines - firstLine));
  if (rawLines.length !== expected) {
    throw invalid("the artifact returned a highlight window with the wrong line count");
  }
  const lines = rawLines.map((line) => {
    if (!isRecord(line) || !Array.isArray(line.tokens)) {
      throw invalid("the artifact returned an invalid highlight line");
    }
    return (line.tokens as readonly unknown[]).map((token): HighlightToken => {
      if (!isRecord(token) || typeof token.text !== "string" || !isHighlightClass(token.class)) {
        throw invalid("the artifact returned an invalid highlight token");
      }
      return { text: token.text, class: token.class };
    });
  });
  return { language, totalLines, complete, lines };
}
