import { isSafeHyperlinkUri, MAX_HYPERLINK_URI_LENGTH } from "@sytui/core";
import { isSafeLinkDisplay } from "@sytui/jsx";
import { MAX_MARKDOWN_INLINE_NODES, MAX_MARKDOWN_LABEL_LENGTH } from "./markdown-stream.ts";

export type InlineToken =
  | Readonly<{ readonly kind: "text"; readonly text: string }>
  | Readonly<{ readonly kind: "emphasis"; readonly strong: boolean; readonly text: string }>
  | Readonly<{ readonly kind: "code"; readonly text: string }>
  | Readonly<{ readonly kind: "strike"; readonly text: string }>
  | Readonly<{ readonly kind: "link"; readonly href: string; readonly text: string }>;

interface LinkSpan {
  readonly end: number;
  readonly hrefEnd: number;
  readonly hrefStart: number;
  readonly label: string;
  readonly labelOffset: number;
  readonly labelEnd: number;
  readonly safe: boolean;
  readonly start: number;
}

interface LabelSafetyIndex {
  readonly invalid: Uint32Array;
  readonly visible: Uint32Array;
}

interface LinkCollection {
  readonly links: readonly LinkSpan[];
  readonly remainderStart?: number;
}

interface LinkCollectionState {
  readonly links: LinkSpan[];
  readonly starts: number[];
  readonly offsets: number[];
  readonly cleanedParts: string[];
  cleanedLength: number;
  remainderStart: number | undefined;
}

interface ParenthesisIndex {
  readonly nextLower: Int32Array;
  readonly overflow: boolean;
}

/** Optional deterministic accounting for the bounded link-index construction. */
export interface InlineParseMetrics {
  scanWork: number;
}

/** Parse inline Markdown in one bounded source scan plus bounded token materialization. */
export function parseInline(source: string, metrics?: InlineParseMetrics): readonly InlineToken[] {
  const collected = collectLinkSpans(source, metrics);
  const tokens: InlineToken[] = [];
  let cursor = 0;
  while (cursor < source.length && tokens.length < MAX_MARKDOWN_INLINE_NODES) {
    const next = nextToken(source, cursor, collected.links, collected.remainderStart);
    if (next === null) {
      appendText(tokens, source.slice(cursor));
      break;
    }
    if (next.start > cursor) appendText(tokens, source.slice(cursor, next.start));
    if (next.token.kind === "text") appendText(tokens, next.token.text);
    else tokens.push(next.token);
    cursor = next.end;
  }
  if (cursor < source.length && tokens.length >= MAX_MARKDOWN_INLINE_NODES) {
    appendText(tokens, source.slice(cursor));
  }
  return Object.freeze(tokens);
}

export function plainInlineText(tokens: readonly InlineToken[]): string {
  return boundedSemanticValue(tokens.map((token) => token.text).join(""));
}

function nextToken(
  source: string,
  from: number,
  links: readonly LinkSpan[],
  remainderStart: number | undefined,
): { readonly end: number; readonly start: number; readonly token: InlineToken } | null {
  let best: { readonly end: number; readonly start: number; readonly token: InlineToken } | null =
    null;
  const linkStart = firstLinkAtOrAfter(links, from);
  for (let index = linkStart; index < links.length; index += 1) {
    const link = links[index];
    if (link === undefined) break;
    if (!link.safe) {
      const blocked: { readonly end: number; readonly start: number; readonly token: InlineToken } =
        {
          end: link.end,
          start: link.start,
          token: { kind: "text", text: source.slice(link.start, link.end) },
        };
      best = earlierToken(best, blocked);
      break;
    }
    const token = materializeLink(source, link);
    if (token !== null) {
      best = { end: link.end, start: link.start, token };
      break;
    }
  }
  if (remainderStart !== undefined && remainderStart >= from && remainderStart < source.length) {
    best = earlierToken(best, {
      end: source.length,
      start: remainderStart,
      token: { kind: "text", text: source.slice(remainderStart) },
    });
  }
  const code = delimitedAt(source, from, "`");
  if (code !== null && (best === null || code.start < best.start)) best = code;
  const strike = delimitedAt(source, from, "~~");
  if (strike !== null && (best === null || strike.start < best.start)) best = strike;
  for (const marker of ["**", "__", "*", "_"] as const) {
    const emphasis = emphasisAt(source, from, marker);
    if (emphasis !== null && (best === null || emphasis.start < best.start)) best = emphasis;
  }
  return best;
}

function earlierToken(
  current: { readonly end: number; readonly start: number; readonly token: InlineToken } | null,
  candidate: { readonly end: number; readonly start: number; readonly token: InlineToken },
): { readonly end: number; readonly start: number; readonly token: InlineToken } {
  return current === null || candidate.start < current.start ? candidate : current;
}

function firstLinkAtOrAfter(links: readonly LinkSpan[], from: number): number {
  let low = 0;
  let high = links.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    const link = links[middle];
    if (link === undefined || link.start < from) low = middle + 1;
    else high = middle;
  }
  return low;
}

function materializeLink(source: string, link: LinkSpan): InlineToken | null {
  const text = boundedText(link.label.slice(link.labelOffset), MAX_MARKDOWN_LABEL_LENGTH);
  if (!isSafeLinkDisplay(text)) return null;
  return {
    kind: "link",
    href: source.slice(link.hrefStart, link.hrefEnd),
    text,
  };
}

function collectLinkSpans(source: string, metrics: InlineParseMetrics | undefined): LinkCollection {
  if (!source.includes("[") || !source.includes("](")) return { links: [] };
  const parenthesis = buildNextLowerParenIndex(source, metrics);
  if (parenthesis.overflow) {
    return { links: [], remainderStart: 0 };
  }
  const state: LinkCollectionState = {
    links: [],
    starts: [],
    offsets: [],
    cleanedParts: [],
    cleanedLength: 0,
    remainderStart: undefined,
  };

  for (let index = 0; index < source.length; index += 1) {
    account(metrics);
    const character = source[index] ?? "";
    if (character === "]" && source[index + 1] === "(") {
      addLinkSpans(source, index, parenthesis.nextLower, state, metrics);
      if (state.remainderStart !== undefined) break;
      state.starts.length = 0;
      state.offsets.length = 0;
      state.cleanedParts.length = 0;
      state.cleanedLength = 0;
      index += 1;
      continue;
    }
    if (character === "[") {
      if (state.starts.length >= MAX_MARKDOWN_INLINE_NODES) {
        state.remainderStart = index;
        break;
      }
      state.starts.push(index);
      state.offsets.push(state.cleanedLength + 1);
    }
    if (state.starts.length > 0 && !isLabelMarker(character)) {
      if (state.cleanedParts.length >= MAX_MARKDOWN_LABEL_LENGTH + MAX_MARKDOWN_INLINE_NODES) {
        state.remainderStart = state.starts[0] ?? index;
        break;
      }
      state.cleanedParts.push(character);
      state.cleanedLength += 1;
    }
  }
  return {
    links: Object.freeze(state.links),
    ...(state.remainderStart === undefined ? {} : { remainderStart: state.remainderStart }),
  };
}

function addLinkSpans(
  source: string,
  labelEnd: number,
  nextLower: Int32Array,
  state: LinkCollectionState,
  metrics: InlineParseMetrics | undefined,
): void {
  if (state.starts.length === 0) return;
  const hrefStart = labelEnd + 2;
  const lower = nextLower[hrefStart] ?? -1;
  const closed = lower > hrefStart && source[lower - 1] === ")";
  const end = closed ? lower - 1 : source.length;
  const spanEnd = closed ? lower : source.length;
  const href = end <= hrefStart ? null : trimmedSpan(source, hrefStart, end, metrics);
  const safeHref =
    closed &&
    href !== null &&
    isSafeHyperlinkUri(source.slice(href.start, href.end)) &&
    href.end > href.start;
  if (href !== null) account(metrics, href.end - href.start);
  const cleaned = state.cleanedParts.join("");
  if (cleaned.length !== state.cleanedLength) return;
  const safety = createLabelSafetyIndex(cleaned, metrics);
  for (let index = 0; index < state.starts.length; index += 1) {
    const start = state.starts[index];
    const offset = state.offsets[index];
    account(metrics);
    if (start === undefined || offset === undefined) continue;
    const image = source[start - 1] === "!";
    if (state.links.length >= MAX_MARKDOWN_INLINE_NODES) {
      state.remainderStart = start;
      return;
    }
    state.links.push({
      end: spanEnd,
      hrefEnd: href?.end ?? hrefStart,
      hrefStart: href?.start ?? hrefStart,
      label: cleaned,
      labelEnd,
      labelOffset: offset,
      safe: !image && safeHref && safeLabelAt(cleaned, safety, offset),
      start,
    });
    if (state.links.length >= MAX_MARKDOWN_INLINE_NODES) {
      state.remainderStart = spanEnd;
      return;
    }
  }
}

function buildNextLowerParenIndex(source: string, metrics?: InlineParseMetrics): ParenthesisIndex {
  const balances = new Int32Array(source.length + 1);
  let balance = 0;
  for (let index = 0; index < source.length; index += 1) {
    account(metrics);
    const character = source[index];
    if (character === "\\") {
      balances[index + 1] = balance;
      if (index + 1 < source.length) {
        balances[index + 2] = balance;
        index += 1;
      }
      continue;
    }
    if (character === "(") balance += 1;
    else if (character === ")") balance -= 1;
    balances[index + 1] = balance;
  }

  const nextLower = new Int32Array(source.length + 1);
  nextLower.fill(-1);
  const stack = new Int32Array(MAX_MARKDOWN_INLINE_NODES);
  let stackLength = 0;
  let overflow = false;
  for (let index = source.length; index >= 0; index -= 1) {
    account(metrics);
    if (overflow) continue;
    while (stackLength > 0) {
      const top = stack[stackLength - 1];
      if (top === undefined || balances[top] < balances[index]) break;
      stackLength -= 1;
    }
    nextLower[index] = stackLength === 0 ? -1 : (stack[stackLength - 1] ?? -1);
    if (stackLength >= stack.length) {
      overflow = true;
      continue;
    }
    stack[stackLength] = index;
    stackLength += 1;
  }
  return { nextLower, overflow };
}

function trimmedSpan(
  source: string,
  start: number,
  end: number,
  metrics?: InlineParseMetrics,
): { readonly end: number; readonly start: number } | null {
  let trimmedStart = start;
  while (trimmedStart < end && isTrimWhitespace(source[trimmedStart])) {
    account(metrics);
    trimmedStart += 1;
  }
  let trimmedEnd = end;
  while (trimmedEnd > trimmedStart && isTrimWhitespace(source[trimmedEnd - 1])) {
    account(metrics);
    trimmedEnd -= 1;
  }
  if (trimmedEnd <= trimmedStart || trimmedEnd - trimmedStart > MAX_HYPERLINK_URI_LENGTH) {
    return null;
  }
  return { end: trimmedEnd, start: trimmedStart };
}

function createLabelSafetyIndex(value: string, metrics?: InlineParseMetrics): LabelSafetyIndex {
  const invalid = new Uint32Array(value.length + 1);
  const visible = new Uint32Array(value.length + 1);
  let invalidCount = 0;
  let visibleCount = 0;
  for (let index = 0; index < value.length;) {
    account(metrics);
    const code = value.charCodeAt(index);
    const next = value.charCodeAt(index + 1);
    const paired = isHighSurrogate(code) && isLowSurrogate(next);
    const width = paired ? 2 : 1;
    if (isUnsafeDisplayCode(code) || isUnpairedSurrogate(code, paired)) invalidCount += 1;
    if (!isTrimWhitespace(value, index)) visibleCount += 1;
    invalid[index + 1] = invalidCount;
    visible[index + 1] = visibleCount;
    if (width === 2) {
      invalid[index + 2] = invalidCount;
      visible[index + 2] = visibleCount;
    }
    index += width;
  }
  return { invalid, visible };
}

function safeLabelAt(value: string, safety: LabelSafetyIndex, offset: number): boolean {
  const limit = Math.min(offset + MAX_MARKDOWN_LABEL_LENGTH, value.length);
  let end = limit;
  if (end > offset && isHighSurrogate(value.charCodeAt(end - 1))) end -= 1;
  if (end <= offset || isLowSurrogate(value.charCodeAt(offset))) return false;
  return (
    safety.invalid[end] === safety.invalid[offset] && safety.visible[end] > safety.visible[offset]
  );
}

function isUnpairedSurrogate(code: number, paired: boolean): boolean {
  return (isHighSurrogate(code) || isLowSurrogate(code)) && !paired;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isUnsafeDisplayCode(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x200e ||
    code === 0x200f ||
    code === 0x2028 ||
    code === 0x2029 ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

function isLabelMarker(value: string): boolean {
  return value === "*" || value === "_" || value === "~" || value === "`";
}

function isTrimWhitespace(value: string | undefined, index = 0): boolean {
  if (value === undefined) return false;
  const code = value.charCodeAt(index);
  const width = isHighSurrogate(code) && isLowSurrogate(value.charCodeAt(index + 1)) ? 2 : 1;
  return value.slice(index, index + width).trim().length === 0;
}

function delimitedAt(
  source: string,
  from: number,
  marker: "`" | "~~",
): { readonly end: number; readonly start: number; readonly token: InlineToken } | null {
  const start = source.indexOf(marker, from);
  if (start < 0) return null;
  const end = source.indexOf(marker, start + marker.length);
  if (end <= start + marker.length) return null;
  return {
    start,
    end: end + marker.length,
    token: {
      kind: marker === "`" ? "code" : "strike",
      text: source.slice(start + marker.length, end),
    },
  };
}

function emphasisAt(
  source: string,
  from: number,
  marker: "**" | "__" | "*" | "_",
): { readonly end: number; readonly start: number; readonly token: InlineToken } | null {
  const start = source.indexOf(marker, from);
  if (start < 0) return null;
  const endMarker = source.indexOf(marker, start + marker.length);
  if (endMarker <= start + marker.length) return null;
  return {
    end: endMarker + marker.length,
    start,
    token: {
      kind: "emphasis",
      strong: marker.length === 2,
      text: source.slice(start + marker.length, endMarker),
    },
  };
}

function appendText(tokens: InlineToken[], text: string): void {
  if (text.length === 0) return;
  const previous = tokens.at(-1);
  if (previous?.kind === "text") {
    tokens[tokens.length - 1] = { kind: "text", text: previous.text + text };
    return;
  }
  tokens.push({ kind: "text", text });
}

function boundedText(value: string, maximum: number): string {
  if (value.length <= maximum) return value;
  const result = value.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return isHighSurrogate(final) ? result.slice(0, -1) : result;
}

function boundedSemanticValue(value: string): string {
  return boundedText(value, 65_536);
}

function account(metrics: InlineParseMetrics | undefined, amount = 1): void {
  if (metrics !== undefined) metrics.scanWork += amount;
}
