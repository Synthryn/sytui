import type { ReactElement } from "react";
import type {
  HighlightRequest,
  HighlightResult,
  HighlightToken,
  MarkupProvider,
} from "../../jsx/index.ts";

type Line = readonly HighlightToken[];

/**
 * What one code block keeps between renders: the last highlighted window and the element of each
 * line. A line's tokens depend only on the lines before it, so code that only grew highlights
 * again from its last line, and a line whose tokens are the same array keeps its element.
 */
export class CodeCache {
  #request: HighlightRequest | null = null;
  #result: HighlightResult | null = null;
  #look = "";
  #elements = new WeakMap<Line, ReactElement>();

  highlight(markup: MarkupProvider, request: HighlightRequest): HighlightResult {
    const before = this.#request;
    const kept = this.#result;
    let result: HighlightResult | null = null;
    if (
      before !== null &&
      kept?.complete === true &&
      before.language === request.language &&
      before.firstLine === request.firstLine &&
      before.lineLimit === request.lineLimit
    ) {
      if (before.code === request.code) return kept;
      result = grown(markup, request, before.code, kept);
    }
    result ??= markup.highlight(request);
    this.#request = request;
    this.#result = result;
    return result;
  }

  lines(
    look: string,
    lines: readonly Line[],
    first: number,
    marked: unknown,
    make: (tokens: Line, index: number) => ReactElement,
  ): ReactElement[] {
    const used = `${look}${String(first)}${JSON.stringify(marked)}`;
    if (used !== this.#look) {
      this.#look = used;
      this.#elements = new WeakMap();
    }
    return lines.map((tokens, index) => {
      let element = this.#elements.get(tokens);
      if (element === undefined) {
        element = make(tokens, index);
        this.#elements.set(tokens, element);
      }
      return element;
    });
  }
}

/** The window of `request` when its code only added text to `before.code`, or null when it did not. */
function grown(
  markup: MarkupProvider,
  request: HighlightRequest,
  before: string,
  result: HighlightResult,
): HighlightResult | null {
  const { code, firstLine, lineLimit } = request;
  if (before === "" || code.length < before.length) return null;
  // `===` on slices compares in bulk; `startsWith` goes character by character.
  if (code.slice(0, before.length) !== before) return null;
  // Text may have been added to the last line, so it is highlighted again unless a newline ended it.
  const whole = before.endsWith("\n") ? result.totalLines : result.totalLines - 1;
  const keep = Math.min(result.lines.length, whole - firstLine);
  if (keep < 1) return null;
  const totalLines = whole + countLines(code, before);
  const count = Math.min(lineLimit, totalLines - firstLine) - keep;
  if (count < 1) return { ...result, totalLines, lines: result.lines.slice(0, keep) };
  if (result.language === "") return null;
  // The provider remembers the parser state at the start of the last line it saw.
  const tail = markup.highlight({ ...request, firstLine: firstLine + keep, lineLimit: count });
  if (!tail.complete) return null;
  return {
    language: result.language,
    totalLines,
    complete: true,
    lines: result.lines.slice(0, keep).concat(tail.lines),
  };
}

/** Lines of `code` from the line where its first part `before` ends. */
function countLines(code: string, before: string): number {
  let count = 0;
  let from = before.endsWith("\n") ? before.length : before.lastIndexOf("\n") + 1;
  while (from < code.length) {
    count += 1;
    const next = code.indexOf("\n", from);
    if (next === -1) break;
    from = next + 1;
  }
  return count;
}
