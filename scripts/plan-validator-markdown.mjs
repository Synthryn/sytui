import {
  assertMarkdownInputBounds,
  assertInlineInputBounds,
  MAX_DECLARATION_CANDIDATES,
  MAX_CONTAINER_NESTING,
  MAX_TABLE_ROWS,
  matchingInlineDelimiters,
  MAX_INLINE_NESTING,
  htmlTagBoundaryEnds,
  reviewerSeverityDeclarationFromLine as rawReviewerSeverityDeclarationFromLine,
  reviewerSeverityFromLine as rawReviewerSeverityFromLine,
} from "./plan-validator-bounds.mjs";
import {
  ESCAPABLE_MARKDOWN_CHARACTERS,
  HTML_TYPE_1_TAGS,
  HTML_TYPE_6_TAGS,
  NAMED_HTML_CHARACTER_REFERENCES,
  TERMINAL_DISPOSITION_TEXT,
} from "./plan-validator-markdown-data.mjs";
import { isFindingSpecificIdentifier as isFindingIdentifierValue } from "./plan-validator-finding.mjs";

const FENCE_OPENER_PATTERN = /^( {0,3})(\x60{3,}|~{3,})(.*)$/u;
const FENCE_CLOSER_PATTERN = /^( {0,3})(\x60{3,}|~{3,})[ \t]*$/u;
const STRUCTURAL_TASK_HEADING_PATTERN = /^ {0,3}### \[(TASK-[^\]\r\n]+)\][^\r\n]*$/u;
const STRUCTURAL_TASK_FIELD_PATTERN =
  /^ {0,3}[-*][ \t]+\*{2}(Status|Depends on|Owner):\*{2}[ \t]*([^\r\n]*)$/iu;
const HTML_TAG_START_PATTERN =
  /^ {0,3}<(?<closing>\/)?(?<tag>[A-Za-z][A-Za-z0-9-]*)(?=[ \t]|>|\/>|$)/u;
const HTML_RAW_TEXT_TAG_START_PATTERN = /^ {0,3}<(?<tag>pre|script|style|textarea)(?=[ \t>]|$)/iu;
const HTML_TYPE_1_END_PATTERN = /<\/(?:pre|script|style|textarea)>/iu;
const ATX_HEADING_PATTERN = /^ {0,3}#{1,6}(?:[ \t]+|$)/u;
const SETEXT_HEADING_PATTERN = /^ {0,3}(?:=+|-+)[ \t]*$/u;
const THEMATIC_BREAK_PATTERN = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/u;
const TERMINAL_DISPOSITION_SET = new Set(TERMINAL_DISPOSITION_TEXT);
const RAW_PAYLOAD_SUFFIX_CHARACTERS = "\"'`)/\\]}.,;:!?";
const ROOT_REVIEWER_SEVERITY_PATTERN = /^ {0,3}(?:[-*][ \t]+)?\*{0,2}Severity\s*:/iu;

function maskLine(line) {
  return line.replace(/[^\r]/g, " ");
}

function tokenizeMarkdownLines(source) {
  const lines = [];
  let lineStart = 0;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character !== "\r" && character !== "\n") continue;
    lines.push(
      Object.freeze({
        index: lineStart,
        line: source.slice(lineStart, index),
      }),
    );
    if (character === "\r" && source[index + 1] === "\n") index += 1;
    lineStart = index + 1;
  }
  lines.push(Object.freeze({ index: lineStart, line: source.slice(lineStart) }));
  return lines;
}

function indentationWidth(line) {
  let width = 0;
  for (const character of line) {
    if (character === " ") width += 1;
    else if (character === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

function visualWidth(text) {
  let width = 0;
  for (const character of text) {
    if (character === "\t") width += 4 - (width % 4);
    else width += 1;
  }
  return width;
}

function containerView(line) {
  let rest = line;
  const tokens = [];
  let prefixWidth = 0;
  while (true) {
    const blockQuote = rest.match(/^ {0,3}>[ \t]?/u);
    if (blockQuote !== null) {
      if (tokens.length >= MAX_CONTAINER_NESTING) {
        throw new Error(
          `plan Markdown container nesting exceeds maximum depth of ${String(MAX_CONTAINER_NESTING)}`,
        );
      }
      tokens.push("quote");
      rest = rest.slice(blockQuote[0].length);
      prefixWidth += visualWidth(blockQuote[0]);
      continue;
    }
    const list = rest.match(/^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/u);
    if (list !== null) {
      if (tokens.length >= MAX_CONTAINER_NESTING) {
        throw new Error(
          `plan Markdown container nesting exceeds maximum depth of ${String(MAX_CONTAINER_NESTING)}`,
        );
      }
      tokens.push("list");
      rest = rest.slice(list[0].length);
      prefixWidth += visualWidth(list[0]);
      continue;
    }
    break;
  }
  const indent = indentationWidth(rest);
  return Object.freeze({ indent, prefixWidth, rest, tokens: Object.freeze(tokens) });
}

function sameContainer(left, right) {
  return (
    left.tokens.length === right.tokens.length &&
    left.tokens.every((token, index) => token === right.tokens[index])
  );
}

function fenceOpener(view) {
  const match = view.rest.match(FENCE_OPENER_PATTERN);
  if (match === null) return undefined;
  const character = match[2][0];
  if (character === "\x60" && match[3].includes("\x60")) return undefined;
  return Object.freeze({
    character,
    container: view,
    length: match[2].length,
    prefixWidth: view.prefixWidth,
  });
}

function fenceCloser(view, opener) {
  const match = view.rest.match(FENCE_CLOSER_PATTERN);
  if (match === null || match[2][0] !== opener.character) return false;
  if (match[2].length < opener.length) return false;
  if (sameContainer(view, opener.container)) {
    return (
      view.indent <= 3 &&
      (view.prefixWidth === opener.prefixWidth ||
        opener.container.tokens.every((token) => token === "quote"))
    );
  }
  if (
    opener.container.tokens.length > 0 &&
    opener.container.tokens.at(-1) === "list" &&
    view.tokens.length < opener.container.tokens.length &&
    view.tokens.every((token, index) => token === opener.container.tokens[index]) &&
    view.tokens.every((token) => token !== "list")
  ) {
    return view.prefixWidth + view.indent === opener.prefixWidth + opener.container.indent;
  }
  return false;
}

function maskHtmlComments(line, open) {
  let cursor = 0;
  let commentOpen = open;
  let hadComment = open;
  let visible = "";
  let hidden = "";
  while (cursor < line.length) {
    if (commentOpen) {
      const close = line.indexOf("-->", cursor);
      if (close < 0) {
        const comment = line.slice(cursor);
        hidden += comment;
        visible += maskLine(comment);
        cursor = line.length;
        break;
      }
      const comment = line.slice(cursor, close + 3);
      hidden += comment;
      visible += maskLine(comment);
      cursor = close + 3;
      commentOpen = false;
      continue;
    }
    const openIndex = line.indexOf("<!--", cursor);
    if (openIndex < 0) {
      visible += line.slice(cursor);
      cursor = line.length;
      break;
    }
    const emptyCommentLength = line.startsWith("<!--->", openIndex)
      ? 6
      : line.startsWith("<!-->", openIndex)
        ? 5
        : 0;
    if (emptyCommentLength > 0) {
      const comment = line.slice(openIndex, openIndex + emptyCommentLength);
      hidden += comment;
      visible += line.slice(cursor, openIndex) + maskLine(comment);
      cursor = openIndex + emptyCommentLength;
      hadComment = true;
      continue;
    }
    const comment = line.slice(openIndex, openIndex + 4);
    hidden += comment;
    visible += line.slice(cursor, openIndex) + maskLine(comment);
    cursor = openIndex + 4;
    commentOpen = true;
    hadComment = true;
  }
  return Object.freeze({ hadComment, hidden, line: visible, open: commentOpen });
}

function maskHtmlCommentBlockLine(line, start, open) {
  let cursor = start,
    commentOpen = open,
    hidden = "",
    visible = line.slice(0, start);
  while (true) {
    if (commentOpen) {
      const close = line.indexOf("-->", cursor);
      if (close < 0) {
        const comment = line.slice(cursor);
        hidden += comment;
        visible += maskLine(comment);
        return Object.freeze({ hidden, invalidTail: false, line: visible, open: true });
      }
      const comment = line.slice(cursor, close + 3);
      hidden += comment;
      visible += maskLine(comment);
      cursor = close + 3;
      commentOpen = false;
    }
    const whitespace = line.slice(cursor).match(/^[ \t]*/u)?.[0] ?? "";
    visible += whitespace;
    cursor += whitespace.length;
    if (cursor === line.length) {
      return Object.freeze({ hidden, invalidTail: false, line: visible, open: false });
    }
    if (!line.startsWith("<!--", cursor)) {
      visible += line.slice(cursor);
      return Object.freeze({ hidden, invalidTail: true, line: visible, open: false });
    }
    const emptyCommentLength = line.startsWith("<!--->", cursor)
      ? 6
      : line.startsWith("<!-->", cursor)
        ? 5
        : 0;
    if (emptyCommentLength > 0) {
      const comment = line.slice(cursor, cursor + emptyCommentLength);
      hidden += comment;
      visible += maskLine(comment);
      cursor += emptyCommentLength;
      continue;
    }
    const opener = line.slice(cursor, cursor + 4);
    hidden += opener;
    visible += maskLine(opener);
    cursor += opener.length;
    commentOpen = true;
  }
}

function htmlTagStart(line, pattern = HTML_TAG_START_PATTERN) {
  const match = line.match(pattern);
  if (match === null || match.groups === undefined || match.groups.tag === undefined) {
    return undefined;
  }
  return Object.freeze({
    closing: match.groups.closing === "/",
    tag: match.groups.tag.toLowerCase(),
  });
}

function completeHtmlTag(line) {
  const leading = line.match(/^ {0,3}/u)?.[0].length ?? 0;
  const end = htmlTagEnd(line, leading + 1);
  if (end < 0 || /[^ \t]/u.test(line.slice(end + 1))) return undefined;
  const tag = line.slice(leading, end + 1);
  const closing = tag.match(/^<\/(?<name>[A-Za-z][A-Za-z0-9-]*)[ \t]*>$/u);
  if (closing?.groups?.name !== undefined) {
    return Object.freeze({
      closing: true,
      tag: closing.groups.name.toLowerCase(),
    });
  }
  const opening = tag.match(/^<(?<name>[A-Za-z][A-Za-z0-9-]*)(?<attributes>[\s\S]*)>$/u);
  if (opening?.groups?.name === undefined || opening.groups.attributes === undefined) {
    return undefined;
  }
  const attributes = opening.groups.attributes;
  const attributeName = "[A-Za-z_:][A-Za-z0-9:._-]*";
  const attributeValue = "(?:\"[^\"]*\"|'[^']*'|[^\\s\"'=<>`]+)";
  const attribute = new RegExp(`^(?:${attributeName})(?:[ \\t]*=[ \\t]*${attributeValue})?`, "u");
  let cursor = 0;
  while (cursor < attributes.length && /[ \t]/u.test(attributes[cursor] ?? "")) cursor += 1;
  let selfClosing = false;
  if (attributes.endsWith("/")) {
    selfClosing = true;
    while (cursor < attributes.length - 1 && /[ \t]/u.test(attributes[cursor] ?? "")) {
      cursor += 1;
    }
  }
  const attributeEnd = selfClosing ? attributes.length - 1 : attributes.length;
  while (cursor < attributeEnd) {
    const match = attributes.slice(cursor, attributeEnd).match(attribute);
    if (match === null) return undefined;
    cursor += match[0].length;
    while (cursor < attributeEnd && /[ \t]/u.test(attributes[cursor] ?? "")) cursor += 1;
  }
  return Object.freeze({
    closing: false,
    selfClosing,
    tag: opening.groups.name.toLowerCase(),
  });
}

function htmlBlockStart(line, { paragraphActive = false } = {}) {
  const container = containerView(line);
  const candidate = container.rest;
  if (/^ {0,3}<!--/u.test(candidate)) {
    return Object.freeze({
      container,
      empty: /^ {0,3}<!--(?:>|->)/u.test(candidate),
      kind: "comment",
    });
  }
  if (/^ {0,3}<\?/u.test(candidate)) {
    return Object.freeze({ container, kind: "processing-instruction" });
  }
  if (/^ {0,3}<!\[CDATA\[/u.test(candidate)) return Object.freeze({ container, kind: "cdata" });
  if (/^ {0,3}<![A-Za-z]/u.test(candidate)) {
    return Object.freeze({ container, kind: "declaration" });
  }

  const rawTextTag = htmlTagStart(candidate, HTML_RAW_TEXT_TAG_START_PATTERN);
  if (rawTextTag !== undefined) {
    return Object.freeze({ container, kind: "tag", tag: rawTextTag.tag });
  }
  const tag = htmlTagStart(candidate);
  if (tag !== undefined && HTML_TYPE_6_TAGS.has(tag.tag)) {
    return Object.freeze({ container, kind: "blank-line", tag: tag.tag, type: 6 });
  }
  const complete = completeHtmlTag(candidate);
  if (
    complete !== undefined &&
    !HTML_TYPE_1_TAGS.has(complete.tag) &&
    !HTML_TYPE_6_TAGS.has(complete.tag)
  ) {
    if (paragraphActive) return undefined;
    return Object.freeze({ container, kind: "blank-line", tag: complete.tag, type: 7 });
  }
  return undefined;
}

function paragraphCanContinue(paragraph, line) {
  if (line.trim() === "") return false;
  const current = containerView(line);
  if (sameContainer(current, paragraph.container)) return true;
  if (paragraph.container.tokens.length === 0) return false;
  if (
    current.tokens.length > paragraph.container.tokens.length &&
    paragraph.container.tokens.every((token, index) => current.tokens[index] === token)
  ) {
    return true;
  }
  return current.tokens.length === 0;
}

function linkReferenceDefinition(value) {
  return /^ {0,3}\[[^\r\n]*?\]:/u.test(value);
}

function paragraphContentState(line, view, code, paragraph) {
  if (code || view.rest.trim() === "") return undefined;
  if (strictTableCells(line) !== undefined || strictTableCells(view.rest) !== undefined) {
    return undefined;
  }
  if (ATX_HEADING_PATTERN.test(view.rest)) return undefined;
  if (THEMATIC_BREAK_PATTERN.test(view.rest)) return undefined;
  const continuesParagraph = paragraph !== undefined && paragraphCanContinue(paragraph, line);
  if (linkReferenceDefinition(view.rest) && !continuesParagraph) return undefined;
  if (continuesParagraph && SETEXT_HEADING_PATTERN.test(view.rest)) {
    return undefined;
  }
  return Object.freeze({
    container: view,
  });
}

function htmlBlockContainerContinues(block, line) {
  const current = containerView(line);
  const expected = block.container;
  if (sameContainer(current, expected)) return true;
  if (expected.tokens.length === 0) return true;
  if (
    current.tokens.length > expected.tokens.length &&
    expected.tokens.every((token, index) => current.tokens[index] === token)
  ) {
    return true;
  }
  const last = expected.tokens.at(-1);
  if (last !== "list" || current.tokens.length !== expected.tokens.length - 1) return false;
  if (!current.tokens.every((token, index) => token === expected.tokens[index])) return false;
  return current.prefixWidth + current.indent >= expected.prefixWidth + expected.indent;
}

function htmlBlockEnds(block, line) {
  switch (block.kind) {
    case "tag":
      return HTML_TYPE_1_END_PATTERN.test(line);
    case "processing-instruction":
      return line.includes("?>");
    case "declaration":
      return line.includes(">");
    case "cdata":
      return line.includes("]]>");
    case "blank-line":
      return /^[ \t]*$/u.test(containerView(line).rest);
    default:
      return false;
  }
}

function ambiguousHtmlBlockStart(line) {
  const candidate = containerView(line).rest;
  const tag = htmlTagStart(candidate);
  if (tag === undefined) {
    return /^ {0,3}<\/?[A-Za-z][A-Za-z0-9-]*(?:\/|[ \t]|$)/u.test(candidate);
  }
  const leading = candidate.match(/^ {0,3}/u)?.[0].length ?? 0;
  const end = htmlTagEnd(candidate, leading + 1);
  if (end < 0) return true;
  return completeHtmlTag(candidate.slice(0, end + 1)) === undefined;
}

function strictTableCells(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return undefined;
  return trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function decodeHtmlCharacterReferences(value) {
  return value.replace(/&(?:#(?:[xX][0-9A-Fa-f]+|[0-9]+)|[A-Za-z][A-Za-z0-9]+);?/gu, (entity) => {
    if (entity.startsWith("&#")) {
      const hexadecimal = entity[2] === "x" || entity[2] === "X";
      const digits = entity.slice(hexadecimal ? 3 : 2).replace(/;$/u, "");
      const codePoint = Number.parseInt(digits, hexadecimal ? 16 : 10);
      if (
        !Number.isInteger(codePoint) ||
        codePoint === 0 ||
        codePoint > 0x10ffff ||
        (codePoint >= 0xd800 && codePoint <= 0xdfff)
      ) {
        return "\ufffd";
      }
      return String.fromCodePoint(codePoint);
    }
    const name = entity.slice(1).replace(/;$/u, "");
    return (
      NAMED_HTML_CHARACTER_REFERENCES[name] ??
      NAMED_HTML_CHARACTER_REFERENCES[name.toLowerCase()] ??
      entity
    );
  });
}

function htmlTagEnd(value, start) {
  let quote;
  for (let index = start; index < value.length; index += 1) {
    const character = value[index];
    if (quote !== undefined) {
      if (character === quote) quote = undefined;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === ">") {
      return index;
    }
  }
  return -1;
}

function maskPayloadDelimiters(value, separator) {
  let output = "";
  const tagBoundaries = htmlTagBoundaryEnds(value);
  for (let index = 0; index < value.length; index += 1) {
    if (value.startsWith("<!--", index)) {
      output += separator;
      index += 3;
      continue;
    }
    if (value.startsWith("-->", index)) {
      output += separator;
      index += 2;
      continue;
    }
    if (value.startsWith("<![CDATA[", index)) {
      output += separator;
      index += 8;
      continue;
    }
    if (value.startsWith("]]>", index)) {
      output += separator;
      index += 2;
      continue;
    }
    if (value.startsWith("<?", index)) {
      output += separator;
      index += 1;
      while (index + 1 < value.length && /[A-Za-z0-9_.:-]/u.test(value[index + 1])) {
        index += 1;
      }
      continue;
    }
    if (value.startsWith("?>", index)) {
      output += separator;
      index += 1;
      continue;
    }
    if (value[index] === "<") {
      const end = tagBoundaries?.[index + 1] ?? -1;
      if (end >= 0) {
        output += separator + value.slice(index + 1, end) + separator;
        index = end;
        continue;
      }
    }
    if (value[index] === ">") {
      output += separator;
      continue;
    }
    output += value[index];
  }
  return output;
}

function htmlTagText(tag) {
  const name = tag.match(/^<\/?(?<name>[A-Za-z][A-Za-z0-9:-]*)\b/u)?.groups?.name;
  if (name?.toLowerCase() !== "img") return "";
  const quoted = tag.match(/\balt\s*=\s*(?<quote>["'])(?<value>.*?)\k<quote>/iu)?.groups?.value;
  if (quoted !== undefined) return quoted;
  return tag.match(/\balt\s*=\s*(?<value>[^\s"'=<>`]+)/iu)?.groups?.value ?? "";
}

function inlineRenderedText(value) {
  const delimiters = matchingInlineDelimiters(value);
  const tagBoundaries = htmlTagBoundaryEnds(value);
  let output = "";
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "\\") {
      const next = value[index + 1];
      if (next !== undefined && ESCAPABLE_MARKDOWN_CHARACTERS.includes(next)) {
        output += next;
        index += 1;
      } else if (next === "\n") {
        index += 1;
      } else {
        output += character;
      }
      continue;
    }
    if (value.startsWith("<!--", index)) {
      const close = value.indexOf("-->", index + 4);
      index = close < 0 ? value.length : close + 2;
      continue;
    }
    if (character === "<") {
      const end = tagBoundaries?.[index + 1] ?? -1;
      if (end >= 0) {
        const tag = value.slice(index, end + 1);
        if (/^<\/?(?:https?:\/\/|mailto:)/iu.test(tag)) {
          output += tag.slice(1, -1);
        } else {
          output += htmlTagText(tag);
        }
        index = end;
        continue;
      }
    }
    if (character === "`") {
      let run = 1;
      while (value[index + run] === "`") run += 1;
      const close = value.indexOf("`".repeat(run), index + run);
      if (close >= 0) {
        output += value.slice(index + run, close).replace(/[\r\n]+/gu, " ");
        index = close + run - 1;
        continue;
      }
    }
    const image = character === "!" && value[index + 1] === "[";
    if (image || character === "[") {
      const open = image ? index + 1 : index;
      const close = delimiters.brackets.get(open) ?? -1;
      if (close >= 0) {
        const label = value.slice(open + 1, close);
        const next = value[close + 1];
        let end = close;
        if (next === "(") {
          const destinationEnd = delimiters.parentheses.get(close + 1) ?? -1;
          if (destinationEnd >= 0) end = destinationEnd;
        } else if (next === "[") {
          const referenceEnd = delimiters.brackets.get(close + 1) ?? -1;
          if (referenceEnd >= 0) end = referenceEnd;
        } else if (image) {
          end = close;
        }
        if (end !== close || image) {
          output += label;
          index = end;
          continue;
        }
      }
    }
    output += character;
  }
  return output;
}

export function normalizeMarkdownInline(value) {
  let normalized = String(value).trim();
  assertInlineInputBounds(normalized);
  const maxPasses = MAX_INLINE_NESTING + 1;
  const seen = new Set([normalized]);
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const rendered = inlineRenderedText(normalized);
    const decoded = decodeHtmlCharacterReferences(rendered);
    if (decoded === normalized) {
      return normalized
        .replace(/[\u2010-\u2015\u2212]/gu, "-")
        .replace(/[*_~]/gu, "")
        .replace(/\s+/gu, " ")
        .trim();
    }
    if (seen.has(decoded)) {
      throw new Error("plan Markdown inline normalization did not converge");
    }
    seen.add(decoded);
    normalized = decoded;
  }
  throw new Error(
    `plan Markdown inline normalization exceeded its depth limit of ${String(MAX_INLINE_NESTING)}`,
  );
}

export function reviewerSeverityFromLine(value) {
  return rawReviewerSeverityFromLine(normalizeMarkdownInline(value));
}

export function reviewerSeverityDeclarationFromLine(value) {
  return rawReviewerSeverityDeclarationFromLine(normalizeMarkdownInline(value));
}

function isDispositionHeaderCell(cell) {
  return /^(?:(?:final|finding) )?(?:disposition|resolution|status|result|outcome)$/iu.test(
    normalizeMarkdownInline(cell),
  );
}

function isFindingTableHeaderCell(cell) {
  return /^(?:accepted )?findings?(?:\s+ids?)?$|^issues?$/iu.test(normalizeMarkdownInline(cell));
}

export function isFindingSpecificIdentifier(value) {
  return isFindingIdentifierValue(value, normalizeMarkdownInline);
}

export function looksLikeFindingDispositionRow(cells) {
  if (
    cells.length < 2 ||
    cells.filter((cell) => normalizeMarkdownInline(cell).length > 0).length < 2
  ) {
    return false;
  }
  const hasFinding = cells.some(isFindingSpecificIdentifier);
  const hasDisposition = cells.some((cell) =>
    TERMINAL_DISPOSITION_SET.has(normalizeMarkdownInline(cell)),
  );
  return hasFinding && hasDisposition;
}

function tableLineCandidates(line) {
  const candidates = new Set([line, containerView(line).rest]);
  return [...candidates];
}

function structuralLineCandidates(line) {
  const candidates = new Set([line, line.trimStart(), containerView(line).rest]);
  let unquoted = line;
  while (true) {
    const match = unquoted.match(/^ {0,3}>[ \t]?/u);
    if (match === null) break;
    unquoted = unquoted.slice(match[0].length);
    candidates.add(unquoted);
    candidates.add(unquoted.trimStart());
    candidates.add(containerView(unquoted).rest);
  }
  return [...candidates];
}

function structuralFieldCounts(line) {
  const counts = { dependencies: 0, statuses: 0 };
  const seen = new Set();
  for (const candidate of structuralLineCandidates(line)) {
    const match = candidate.match(STRUCTURAL_TASK_FIELD_PATTERN);
    if (match === null) continue;
    const key = `${match[1].toLowerCase()}\u0000${match[2].trim()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (match[1].toLowerCase() === "status") counts.statuses += 1;
    else counts.dependencies += 1;
  }
  return counts;
}

function canonicalTableMarkerCount(line) {
  let count = 0;
  for (const candidate of tableLineCandidates(line)) {
    const cells = strictTableCells(candidate);
    if (
      cells !== undefined &&
      cells.length === 3 &&
      cells.some(isFindingTableHeaderCell) &&
      cells.some(isDispositionHeaderCell)
    ) {
      count += 1;
      break;
    }
  }
  return count;
}

function canonicalEvidenceRowCount(line) {
  return tableLineCandidates(line).some((candidate) => {
    const cells = strictTableCells(candidate);
    return cells !== undefined && looksLikeFindingDispositionRow(cells);
  })
    ? 1
    : 0;
}

function structuralMarkerCounts(line) {
  const fields = structuralFieldCounts(line);
  const taskHeadings = new Set();
  for (const candidate of structuralLineCandidates(line)) {
    const match = candidate.match(STRUCTURAL_TASK_HEADING_PATTERN);
    if (match !== null) taskHeadings.add(match[1]);
  }
  return Object.freeze({
    canonicalTables: canonicalTableMarkerCount(line),
    evidenceRows: canonicalEvidenceRowCount(line),
    dependencies: fields.dependencies,
    statuses: fields.statuses,
    taskHeadings: taskHeadings.size,
  });
}

function addPayloadSliceCandidates(candidates, value) {
  const variants = new Set([
    value,
    maskPayloadDelimiters(value, " "),
    maskPayloadDelimiters(value, "\n"),
  ]);
  for (const variant of variants) {
    addRawPayloadCandidates(candidates, variant);
    for (const line of variant.split(/\r?\n/gu)) {
      for (const match of line.matchAll(/(?:^|[^\w])(### \[TASK-[^\]\r\n]+\][^\r\n]*)/gu)) {
        addRawPayloadCandidates(candidates, match[1]);
      }
      for (const match of line.matchAll(
        /(?:^|[^\w])([-*][ \t]+\*{2}(?:Status|Depends on|Owner):\*{2}[ \t]*[^\r\n]*)/giu,
      )) {
        addRawPayloadCandidates(candidates, match[1]);
      }
      for (const match of line.matchAll(
        /(?:^|[^\w])((?:[-*][ \t]+)?\*{0,2}Severity\s*:\s*\*{0,2}[^\r\n]*)/giu,
      )) {
        addRawPayloadCandidates(candidates, match[1]);
      }
      const pipeIndexes = [];
      for (let index = 0; index < line.length; index += 1) {
        if (line[index] === "|") pipeIndexes.push(index);
      }
      for (let start = 0; start + 3 < pipeIndexes.length; start += 1) {
        addRawPayloadCandidates(
          candidates,
          line.slice(pipeIndexes[start], pipeIndexes[start + 3] + 1),
        );
      }
    }
  }
}

function addDeclarationCandidate(candidates, value) {
  if (candidates.has(value)) return;
  if (candidates.size >= MAX_DECLARATION_CANDIDATES) {
    throw new Error(
      `plan declaration parsing exceeds maximum candidate count of ${String(MAX_DECLARATION_CANDIDATES)}`,
    );
  }
  candidates.add(value);
}

function declarationLineCandidates(line) {
  const candidates = new Set();
  for (const candidate of structuralLineCandidates(line)) {
    addDeclarationCandidate(candidates, candidate);
  }
  const pending = Array.from(candidates);
  for (const candidate of pending) {
    const trimmed = candidate.trim();
    for (const match of trimmed.matchAll(/<!--\s*([\s\S]*?)\s*-->/gu)) {
      if (!candidates.has(match[1])) {
        addDeclarationCandidate(candidates, match[1]);
        pending.push(match[1]);
      }
    }
    const wrappers = [
      trimmed.match(/^<!--\s*([\s\S]*?)\s*-->$/u)?.[1],
      trimmed.match(/^<!\[CDATA\[\s*([\s\S]*?)\s*\]\]>$/u)?.[1],
      trimmed.match(/^<\?[\s\S]*?\?>\s*([\s\S]*)$/u)?.[1],
      trimmed.match(/^(?:-->|\]\]>|\?>)\s*([\s\S]*)$/u)?.[1],
    ];
    for (const content of wrappers) {
      if (content !== undefined && !candidates.has(content)) {
        addDeclarationCandidate(candidates, content);
        pending.push(content);
      }
    }
  }
  for (const candidate of Array.from(candidates)) addPayloadSliceCandidates(candidates, candidate);
  return [...candidates];
}

function taskFieldKey(match) {
  const label = match[1].toLowerCase();
  const value = normalizeMarkdownInline(match[2]);
  if (label === "depends on") {
    return `${label}\u0000${value
      .split(",")
      .map((part) => part.trim().replace(/^`|`$/gu, ""))
      .join(",")}`;
  }
  return `${label}\u0000${value}`;
}

function stripRawPayloadSuffix(value) {
  const result = value.trim();
  let end = result.length;
  while (end > 0) {
    while (end > 0 && /[ \t]/u.test(result[end - 1] ?? "")) end -= 1;
    if (end === 0) break;
    if (end >= 3 && result.slice(end - 3, end) === "-->") {
      end -= 3;
      continue;
    }
    if (end >= 3 && result.slice(end - 3, end) === "]]>") {
      end -= 3;
      continue;
    }
    if (end >= 2 && result.slice(end - 2, end) === "?>") {
      end -= 2;
      continue;
    }
    if (result[end - 1] === ">") {
      let cursor = end - 2;
      while (cursor >= 0 && /[ \t]/u.test(result[cursor] ?? "")) cursor -= 1;
      const nameEnd = cursor + 1;
      while (cursor >= 0 && /[A-Za-z0-9-]/u.test(result[cursor] ?? "")) cursor -= 1;
      const nameStart = cursor + 1;
      const firstNameCharacter = result[nameStart];
      if (
        nameStart < nameEnd &&
        firstNameCharacter !== undefined &&
        /[A-Za-z]/u.test(firstNameCharacter) &&
        cursor >= 1 &&
        result[cursor] === "/" &&
        result[cursor - 1] === "<"
      ) {
        end = cursor - 1;
        continue;
      }
      end -= 1;
      continue;
    }
    const character = result[end - 1];
    if (character !== undefined && RAW_PAYLOAD_SUFFIX_CHARACTERS.includes(character)) {
      end -= 1;
      continue;
    }
    break;
  }
  return result.slice(0, end).trimEnd();
}

function addRawPayloadCandidates(candidates, value) {
  const current = value.trimEnd();
  addDeclarationCandidate(candidates, current);
  const stripped = stripRawPayloadSuffix(current);
  if (stripped !== current) addDeclarationCandidate(candidates, stripped);
}

function normalizedCellsKey(cells) {
  return JSON.stringify(cells.map((cell) => normalizeMarkdownInline(cell)));
}

function exactDeclarations(line, { normalizeReviewer = true } = {}) {
  const taskIds = new Set();
  const taskFields = new Set();
  const findingHeaders = new Set();
  const findingRows = new Set();
  const reviewerSeverities = new Set();
  for (const candidate of declarationLineCandidates(line)) {
    const heading = candidate.match(/^ {0,3}### \[([^\]\r\n]+)\][^\r\n]*$/u);
    if (heading !== null) {
      const taskId = normalizeMarkdownInline(heading[1]);
      if (taskId.length > 0) taskIds.add(taskId);
    }
    const field = candidate.match(STRUCTURAL_TASK_FIELD_PATTERN);
    if (field !== null) {
      taskFields.add(taskFieldKey(field));
      taskFields.add(
        taskFieldKey({
          1: field[1],
          2: stripRawPayloadSuffix(field[2]),
        }),
      );
    }
    if (
      ROOT_REVIEWER_SEVERITY_PATTERN.test(candidate) ||
      (normalizeReviewer && reviewerSeverityDeclarationFromLine(candidate) !== undefined)
    ) {
      reviewerSeverities.add("reviewer");
    }
    const cells = strictTableCells(candidate);
    if (cells === undefined) continue;
    if (cells.some(isFindingTableHeaderCell) && cells.some(isDispositionHeaderCell)) {
      findingHeaders.add(normalizedCellsKey(cells));
    }
    if (looksLikeFindingDispositionRow(cells)) findingRows.add(normalizedCellsKey(cells));
  }
  return Object.freeze({ findingHeaders, findingRows, reviewerSeverities, taskFields, taskIds });
}

function listMarker(line) {
  const match = line.match(/^( {0,3})(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/u);
  if (match === null) return undefined;
  return Object.freeze({
    indent: indentationWidth(match[1]),
    contentIndent: visualWidth(match[0]),
  });
}

export function markdownLineRecords(source, { releaseMode = false } = {}) {
  assertMarkdownInputBounds(source);
  const records = [];
  let opener;
  let listStack = [];
  let quoteActive = false;
  let htmlCommentOpen = false;
  let htmlBlock;
  let paragraph;
  for (const lineToken of tokenizeMarkdownLines(source)) {
    const rawLine = lineToken.line;
    const inFence = opener !== undefined;
    const line = rawLine;
    const rawView = containerView(line);
    const rawParagraphActive =
      !ATX_HEADING_PATTERN.test(rawView.rest) &&
      paragraph !== undefined &&
      paragraphCanContinue(paragraph, line);
    const rawMarkers = structuralMarkerCounts(line);
    let visibleLine = line;
    let unsupportedText = "";
    let rawLineMasked = false;
    if (inFence) {
      htmlCommentOpen = false;
    } else if (htmlBlock !== undefined) {
      if (htmlBlockContainerContinues(htmlBlock, line)) {
        if (htmlBlock.kind === "comment") {
          const comment = maskHtmlCommentBlockLine(line, 0, true);
          htmlCommentOpen = false;
          rawLineMasked = true;
          visibleLine = comment.line;
          unsupportedText = comment.hidden;
          if (releaseMode && comment.invalidTail) {
            throw new Error(
              `plan release contains unsupported raw HTML block at line ${String(records.length + 1)}`,
            );
          }
          if (!comment.open) htmlBlock = undefined;
        } else {
          unsupportedText = line;
          visibleLine = maskLine(line);
          rawLineMasked = true;
          if (htmlBlockEnds(htmlBlock, line)) htmlBlock = undefined;
        }
      } else {
        if (releaseMode && htmlBlock.kind === "comment") {
          throw new Error("plan release contains an unclosed HTML comment");
        }
        htmlBlock = undefined;
      }
    }
    if (!inFence && !rawLineMasked) {
      if (htmlCommentOpen) {
        const comment = maskHtmlComments(line, true);
        htmlCommentOpen = comment.open;
        visibleLine = comment.line;
        unsupportedText = comment.hidden;
      } else {
        const start = htmlBlockStart(line, { paragraphActive: rawParagraphActive });
        if (start !== undefined) {
          if (releaseMode && start.kind !== "comment") {
            throw new Error(
              `plan release contains unsupported raw HTML block at line ${String(records.length + 1)}`,
            );
          }
          if (start.kind === "comment") {
            const startOffset = line.indexOf("<!--", line.length - start.container.rest.length);
            const comment = maskHtmlCommentBlockLine(line, startOffset, false);
            htmlCommentOpen = false;
            visibleLine = comment.line;
            unsupportedText = comment.hidden;
            if (releaseMode && comment.invalidTail) {
              throw new Error(
                `plan release contains unsupported raw HTML block at line ${String(records.length + 1)}`,
              );
            }
            if (comment.open) {
              htmlBlock = start;
            }
          } else {
            unsupportedText = line;
            visibleLine = maskLine(line);
            htmlCommentOpen = false;
            if (!htmlBlockEnds(start, line)) htmlBlock = start;
          }
        } else {
          if (releaseMode && ambiguousHtmlBlockStart(line)) {
            throw new Error(
              `plan release contains an ambiguous malformed raw HTML container at line ${String(records.length + 1)}`,
            );
          }
          const comment =
            containerView(line).indent >= 4
              ? Object.freeze({ hidden: "", line, open: false })
              : maskHtmlComments(line, false);
          htmlCommentOpen = comment.open;
          visibleLine = comment.line;
          unsupportedText = comment.hidden;
        }
      }
    }
    const view = containerView(visibleLine);
    const paragraphActive =
      !ATX_HEADING_PATTERN.test(view.rest) &&
      paragraph !== undefined &&
      paragraphCanContinue(paragraph, line);
    const currentIndent = indentationWidth(visibleLine);
    const marker = listMarker(visibleLine);
    const quoteContinuation =
      !inFence && !view.tokens.includes("quote") && quoteActive && currentIndent > 0;
    const continuationParentIndex =
      !inFence && !view.tokens.includes("quote")
        ? listStack.findLastIndex((item) => item.contentIndent <= currentIndent)
        : -1;
    const listContinuation = continuationParentIndex >= 0;
    const inContainerContinuation = listContinuation || quoteContinuation;
    const listIndent =
      listContinuation && listStack[continuationParentIndex] !== undefined
        ? listStack[continuationParentIndex].contentIndent
        : 0;
    const relativeIndent = Math.max(0, view.indent - listIndent);
    let maskedLine;
    let fenced = inFence;
    let code =
      unsupportedText.length === 0 && (inFence || (relativeIndent >= 4 && !paragraphActive));
    if (opener !== undefined) {
      if (fenceCloser(view, opener)) opener = undefined;
      maskedLine = maskLine(rawLine);
    } else {
      const nextOpener = fenceOpener(view);
      if (nextOpener !== undefined) {
        opener = nextOpener;
        fenced = true;
        if (nextOpener.container.tokens.length === 0 && !listContinuation) listStack = [];
        code = true;
      }
      maskedLine = code ? maskLine(visibleLine) : visibleLine;
    }
    const rootBlock =
      !code &&
      !view.tokens.includes("quote") &&
      view.tokens.length === 0 &&
      !inContainerContinuation &&
      !(paragraphActive && paragraph?.container.tokens.length > 0 && view.tokens.length === 0) &&
      view.indent <= 3;
    const rootListItem =
      !code &&
      !view.tokens.includes("quote") &&
      marker !== undefined &&
      view.tokens.length === 1 &&
      view.tokens[0] === "list" &&
      !inContainerContinuation;
    records.push(
      Object.freeze({
        code,
        container: view,
        content: view.tokens.length > 0 ? view.rest : visibleLine.trimStart(),
        fenced,
        indent: currentIndent,
        index: lineToken.index,
        lineNumber: records.length + 1,
        line,
        maskedLine,
        rawMarkers,
        rootBlock,
        rootListItem,
        unsupportedText,
        visibleLine,
      }),
    );
    paragraph = paragraphContentState(visibleLine, view, code, paragraph);
    if (!code) {
      if (marker !== undefined) {
        if (listContinuation) {
          listStack = listStack.slice(0, continuationParentIndex + 1);
        } else {
          listStack = [];
        }
        listStack.push(marker);
      } else if (visibleLine.trim() !== "" && !listContinuation && !quoteContinuation) {
        listStack = [];
      }
      if (view.tokens.includes("quote")) quoteActive = true;
      else if (visibleLine.trim() !== "" && currentIndent === 0) quoteActive = false;
    }
  }
  if (opener !== undefined) throw new Error("plan contains an unclosed code fence");
  if (releaseMode && (htmlCommentOpen || htmlBlock?.kind === "comment")) {
    throw new Error("plan release contains an unclosed HTML comment");
  }
  return Object.freeze(records);
}

const STRUCTURAL_SECTION_HEADING_PATTERN = /^ {0,3}#{1,3}(?:[ \t]+|$)/u;

function rootDeclarations(records) {
  const taskIds = new Set();
  const taskFields = new Set();
  const findingHeaders = new Set();
  const findingRows = new Set();
  const headings = records.flatMap((record, recordIndex) => {
    if (record.code || !record.rootBlock) return [];
    const match = record.visibleLine.match(STRUCTURAL_TASK_HEADING_PATTERN);
    if (match === null) return [];
    taskIds.add(match[1]);
    return [
      {
        indent: record.indent,
        recordIndex,
      },
    ];
  });
  for (let headingIndex = 0; headingIndex < headings.length; headingIndex += 1) {
    const heading = headings[headingIndex];
    const startRecord = heading.recordIndex + 1;
    const endRecord = headings[headingIndex + 1]?.recordIndex ?? records.length;
    for (let recordIndex = startRecord; recordIndex < endRecord; recordIndex += 1) {
      const record = records[recordIndex];
      if (record.rootBlock && STRUCTURAL_SECTION_HEADING_PATTERN.test(record.visibleLine)) break;
      if (!record.rootListItem || record.indent !== heading.indent) continue;
      const field = record.visibleLine.match(STRUCTURAL_TASK_FIELD_PATTERN);
      if (field !== null) taskFields.add(taskFieldKey(field));
    }
  }
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.code || !record.rootBlock) continue;
    const cells = strictTableCells(record.visibleLine);
    if (
      cells === undefined ||
      !cells.some(isFindingTableHeaderCell) ||
      !cells.some(isDispositionHeaderCell)
    ) {
      continue;
    }
    findingHeaders.add(normalizedCellsKey(cells));
    for (let rowIndex = index + 1; rowIndex < records.length; rowIndex += 1) {
      if (rowIndex - index > MAX_TABLE_ROWS) {
        throw new Error(
          `plan finding table exceeds maximum length of ${String(MAX_TABLE_ROWS)} rows`,
        );
      }
      const row = records[rowIndex];
      if (!row.rootBlock || row.visibleLine.trim() === "") break;
      const rowCells = strictTableCells(row.visibleLine);
      if (rowCells === undefined) break;
      if (looksLikeFindingDispositionRow(rowCells)) {
        findingRows.add(normalizedCellsKey(rowCells));
      }
    }
  }
  return Object.freeze({ findingHeaders, findingRows, taskFields, taskIds });
}

function assertNoHiddenDuplicate(kind, record) {
  throw new Error(
    `plan structural census does not match document root declarations: hidden or masked duplicate ${kind} at line ${String(record.lineNumber)}`,
  );
}

export function assertStructuralCensus(
  records,
  canonicalTaskIds = [],
  { releaseMode = false } = {},
) {
  const root = rootDeclarations(records);
  const canonicalTaskSet = new Set(canonicalTaskIds);
  for (const record of records) {
    const normalizedReviewerSeverity = record.fenced
      ? undefined
      : reviewerSeverityFromLine(record.line);
    const renderedReviewerSeverity =
      (record.fenced ? undefined : reviewerSeverityFromLine(record.visibleLine)) ??
      (record.fenced ? undefined : reviewerSeverityFromLine(record.content)) ??
      normalizedReviewerSeverity;
    const declarations = exactDeclarations(record.line, {
      normalizeReviewer: !record.code || !record.fenced,
    });
    const hasReviewerDeclaration = declarations.reviewerSeverities.size > 0;
    const hiddenOrNested = !record.rootBlock || record.unsupportedText.length > 0;
    if (!record.code && hiddenOrNested && declarations.findingHeaders.size > 0) {
      assertNoHiddenDuplicate("finding table declaration", record);
    }
    if (!record.code && hiddenOrNested && declarations.findingRows.size > 0) {
      assertNoHiddenDuplicate("finding evidence declaration", record);
    }
    if (
      !record.code &&
      record.unsupportedText.length === 0 &&
      (record.rootBlock || record.rootListItem) &&
      (!hasReviewerDeclaration || renderedReviewerSeverity !== undefined) &&
      (!releaseMode || !hasReviewerDeclaration)
    ) {
      continue;
    }
    if ([...declarations.taskIds].some((id) => root.taskIds.has(id) || canonicalTaskSet.has(id))) {
      assertNoHiddenDuplicate("task heading declaration", record);
    }
    if (
      declarations.taskFields.size > 0 &&
      ((record.unsupportedText !== "" && htmlBlockStart(record.line)?.type === 6) ||
        [...declarations.taskFields].some((field) => root.taskFields.has(field)))
    )
      assertNoHiddenDuplicate("task field declaration", record);
    if ([...declarations.findingHeaders].some((header) => root.findingHeaders.has(header))) {
      assertNoHiddenDuplicate("finding table declaration", record);
    }
    if ([...declarations.findingRows].some((row) => root.findingRows.has(row))) {
      assertNoHiddenDuplicate("finding evidence declaration", record);
    }
    if (hasReviewerDeclaration && !record.fenced) {
      assertNoHiddenDuplicate("reviewer finding declaration", record);
    }
  }
}
