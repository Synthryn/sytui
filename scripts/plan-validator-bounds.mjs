export const MAX_PLAN_FILE_BYTES = 1_048_576;
export const MAX_PLAN_LINE_LENGTH = 65_536;
export const MAX_PLAN_LINES = 16_384;
export const MAX_PLAN_TASKS = 4_096;
export const MAX_DECLARATION_CANDIDATES = 1_024;
export const MAX_DECLARATION_CANDIDATE_BYTES = 262_144;
export const MAX_DECLARATION_WINDOW = 4_096;
export const MAX_DECLARATION_BOUNDARY_CANDIDATES = 16;
export const MAX_REVIEWER_BLOCK_LINES = 256;
export const MAX_TABLE_ROWS = 4_096;
export const MAX_CONTAINER_NESTING = 64;
export const MAX_INLINE_NESTING = 64;
export const MAX_INLINE_INPUT_LENGTH = MAX_PLAN_FILE_BYTES;

const REVIEWER_SEVERITY_PATTERN =
  /^ {0,3}(?:[-*][ \t]+)?\*{0,2}Severity\s*:\s*\*{0,2}\s*(.*?)\s*$/iu;
const REVIEWER_SEVERITY_DECLARATION_PATTERN =
  /^ {0,3}(?:[-*][ \t]+)?\*{0,2}Severity\s*:\s*(.*?)\s*$/iu;

export function assertMarkdownInputBounds(source) {
  if (typeof source !== "string") throw new TypeError("plan source must be text");
  const byteLength = Buffer.byteLength(source, "utf8");
  if (byteLength > MAX_PLAN_FILE_BYTES) {
    throw new Error(`plan source exceeds maximum size of ${String(MAX_PLAN_FILE_BYTES)} bytes`);
  }
  let lineStart = 0;
  let lineNumber = 1;
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] !== "\r" && source[index] !== "\n") continue;
    const length = index - lineStart;
    if (length > MAX_PLAN_LINE_LENGTH) {
      throw new Error(
        `plan line ${String(lineNumber)} exceeds maximum length of ${String(MAX_PLAN_LINE_LENGTH)} characters`,
      );
    }
    if (source[index] === "\r" && source[index + 1] === "\n") index += 1;
    lineStart = index + 1;
    lineNumber += 1;
    if (lineNumber > MAX_PLAN_LINES) {
      throw new Error(`plan source exceeds maximum line count of ${String(MAX_PLAN_LINES)}`);
    }
  }
  const finalLength = source.length - lineStart;
  if (finalLength > MAX_PLAN_LINE_LENGTH) {
    throw new Error(
      `plan line ${String(lineNumber)} exceeds maximum length of ${String(MAX_PLAN_LINE_LENGTH)} characters`,
    );
  }
}

export function assertInlineInputBounds(value) {
  if (typeof value !== "string") throw new TypeError("plan Markdown inline value must be text");
  if (
    value.length > MAX_INLINE_INPUT_LENGTH ||
    Buffer.byteLength(value, "utf8") > MAX_INLINE_INPUT_LENGTH
  ) {
    throw new Error(
      `plan Markdown inline value exceeds maximum length of ${String(MAX_INLINE_INPUT_LENGTH)} characters`,
    );
  }
}

export function matchingInlineDelimiters(value) {
  assertInlineInputBounds(value);
  const brackets = new Map();
  const parentheses = new Map();
  const bracketStack = [];
  const parenthesisStack = [];
  let nestingDepth = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "\\") {
      index += 1;
      continue;
    }
    if (character === "[") {
      nestingDepth += 1;
      if (nestingDepth > MAX_INLINE_NESTING) {
        throw new Error(
          `plan Markdown inline nesting exceeds maximum depth of ${String(MAX_INLINE_NESTING)}`,
        );
      }
      bracketStack.push(index);
    } else if (character === "]") {
      const open = bracketStack.pop();
      if (open !== undefined) {
        brackets.set(open, index);
        nestingDepth -= 1;
      }
    } else if (character === "(") {
      nestingDepth += 1;
      if (nestingDepth > MAX_INLINE_NESTING) {
        throw new Error(
          `plan Markdown inline nesting exceeds maximum depth of ${String(MAX_INLINE_NESTING)}`,
        );
      }
      parenthesisStack.push(index);
    } else if (character === ")") {
      const open = parenthesisStack.pop();
      if (open !== undefined) {
        parentheses.set(open, index);
        nestingDepth -= 1;
      }
    }
  }
  return Object.freeze({ brackets, parentheses });
}

export function reviewerSeverityFromLine(line) {
  const match = line.match(REVIEWER_SEVERITY_PATTERN);
  if (match === null) return undefined;
  const severity = match[1].replaceAll("*", "").trim().toUpperCase();
  return /^P[0-3]$/u.test(severity) ? severity : undefined;
}

export function reviewerSeverityDeclarationFromLine(line) {
  const match = line.match(REVIEWER_SEVERITY_DECLARATION_PATTERN);
  return match === null ? undefined : match[1];
}

export function htmlTagBoundaryEnds(value) {
  if (!value.includes("<")) return undefined;
  const length = value.length;
  const none = new Int32Array(length + 1);
  const single = new Int32Array(length + 1);
  const double = new Int32Array(length + 1);
  for (const state of [none, single, double]) state.fill(-1);
  for (let index = length - 1; index >= 0; index -= 1) {
    const character = value[index];
    const next = index + 1;
    for (const [state, quote] of [
      [single, "'"],
      [double, '"'],
    ]) {
      state[index] = character === quote ? none[next] : state[next];
    }
    none[index] =
      character === ">"
        ? index
        : character === "'"
          ? single[next]
          : character === '"'
            ? double[next]
            : none[next];
  }
  return none;
}
