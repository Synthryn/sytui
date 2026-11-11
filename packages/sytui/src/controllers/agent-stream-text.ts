import { failure, invalidInput, success, type ControllerResult } from "./shared.ts";

export const MAX_STREAM_TEXT_LENGTH = 1_000_000;
export const MAX_STREAM_ID_LENGTH = 256;
/** Matches the native text-delta and protocol UTF-8 source bound. */
export const MAX_TEXT_DELTA_BYTES = 65_536;

/** One bounded text mutation for an active stream entry. */
export type AgentStreamTextDelta = Readonly<{
  readonly id: string;
  readonly kind: "append" | "replace";
  readonly text: string;
}>;

export interface NormalizedAgentStreamTextDelta extends AgentStreamTextDelta {
  readonly sourceBytes: number;
}

export function normalizeTextDelta(
  value: unknown,
): ControllerResult<NormalizedAgentStreamTextDelta> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return failure(invalidInput("agentStream.text-delta", typeof value, "a bounded text delta"));
  }
  const candidate = value as {
    readonly id?: unknown;
    readonly kind?: unknown;
    readonly text?: unknown;
  };
  if (
    typeof candidate.id !== "string" ||
    candidate.id.length === 0 ||
    candidate.id.length > MAX_STREAM_ID_LENGTH ||
    (candidate.kind !== "append" && candidate.kind !== "replace") ||
    typeof candidate.text !== "string" ||
    candidate.text.length > MAX_STREAM_TEXT_LENGTH
  ) {
    return failure(
      invalidInput(
        "agentStream.text-delta",
        "unbounded or malformed delta",
        "an ID, append/replace kind, and bounded text",
      ),
    );
  }
  const sourceBytes = utf8ByteLength(candidate.text);
  if (sourceBytes > MAX_TEXT_DELTA_BYTES) {
    return failure(
      invalidInput(
        "agentStream.text-delta",
        String(sourceBytes),
        `a text delta no larger than ${String(MAX_TEXT_DELTA_BYTES)} UTF-8 bytes`,
      ),
    );
  }
  return success({
    id: candidate.id,
    kind: candidate.kind,
    text: candidate.text,
    sourceBytes,
  });
}

export interface BoundedStreamText {
  readonly value: string;
  readonly truncated: boolean;
}

export function appendText(
  current: string,
  source: string,
  maximumBytes: number,
): BoundedStreamText {
  const sourceStart = utf8TailStart(source, maximumBytes);
  const admittedSource = source.slice(sourceStart);
  const sourceTruncated = sourceStart > 0;
  if (
    !sourceTruncated &&
    current.length + source.length <= MAX_STREAM_TEXT_LENGTH &&
    utf8ByteLength(current) + utf8ByteLength(source) <= maximumBytes
  ) {
    return { value: `${current}${source}`, truncated: false };
  }
  const availableBytes = Math.max(0, maximumBytes - utf8ByteLength(admittedSource));
  const availableUnits = Math.max(0, MAX_STREAM_TEXT_LENGTH - admittedSource.length);
  const currentStart = utf8TailStart(current, availableBytes, availableUnits);
  return {
    value: `${current.slice(currentStart)}${admittedSource}`,
    truncated: sourceTruncated || currentStart > 0,
  };
}

export function replaceText(source: string, maximumBytes: number): BoundedStreamText {
  const end = utf8PrefixEnd(source, maximumBytes, MAX_STREAM_TEXT_LENGTH);
  return { value: source.slice(0, end), truncated: end < source.length };
}

function utf8PrefixEnd(value: string, maximumBytes: number, maximumUnits: number): number {
  let bytes = 0;
  let units = 0;
  let index = 0;
  while (index < value.length) {
    const codePoint = value.codePointAt(index);
    if (codePoint === undefined) break;
    const width = codePoint > 0xffff ? 2 : 1;
    const codeBytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : width === 2 ? 4 : 3;
    if (units + width > maximumUnits || bytes + codeBytes > maximumBytes) break;
    units += width;
    bytes += codeBytes;
    index += width;
  }
  return index;
}

function utf8TailStart(
  value: string,
  maximumBytes: number,
  maximumUnits = MAX_STREAM_TEXT_LENGTH,
): number {
  if (value.length <= maximumUnits && utf8ByteLength(value) <= maximumBytes) return 0;
  let bytes = 0;
  let units = 0;
  let index = value.length;
  while (index > 0) {
    const previous = value.charCodeAt(index - 1);
    const width =
      previous >= 0xdc00 &&
      previous <= 0xdfff &&
      index > 1 &&
      value.charCodeAt(index - 2) >= 0xd800 &&
      value.charCodeAt(index - 2) <= 0xdbff
        ? 2
        : 1;
    const start = index - width;
    const codePoint = value.codePointAt(start) ?? 0;
    const codeBytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : width === 2 ? 4 : 3;
    if (units + width > maximumUnits || bytes + codeBytes > maximumBytes) break;
    units += width;
    bytes += codeBytes;
    index = start;
  }
  return index;
}

export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}
