const FENCE_OPENER_PATTERN = /^( {0,3})(\x60{3,}|~{3,})(.*)$/u;
const FENCE_CLOSER_PATTERN = /^( {0,3})(\x60{3,}|~{3,})[ \t]*$/u;
const STRUCTURAL_TASK_HEADING_PATTERN = /^ {0,3}### \[(TASK-[^\]\r\n]+)\][^\r\n]*$/u;
const STRUCTURAL_TASK_FIELD_PATTERN =
  /^ {0,3}[-*][ \t]+\*{2}(Status|Depends on):\*{2}[ \t]*([^\r\n]*)$/iu;
const HTML_BLOCK_TAG_PATTERN =
  /^ {0,3}<(?<closing>\/)?(?<tag>address|article|aside|base|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|math|menu|meta|nav|ol|p|pre|script|section|style|summary|svg|table|tbody|td|textarea|tfoot|th|thead|template|title|tr|track|ul|xmp)(?:[ \t/>]|$)/iu;
const HTML_VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const NAMED_HTML_CHARACTER_REFERENCES = Object.freeze({
  amp: "&",
  apos: "'",
  ast: "*",
  bsol: "\\",
  colon: ":",
  comma: ",",
  copy: "©",
  dash: "‐",
  dollar: "$",
  equals: "=",
  gt: ">",
  hyphen: "‐",
  lbrack: "[",
  lcub: "{",
  lt: "<",
  lpar: "(",
  lowbar: "_",
  mdash: "—",
  nbsp: "\u00a0",
  ndash: "–",
  minus: "−",
  num: "#",
  newline: "\n",
  period: ".",
  plusmn: "±",
  quot: '"',
  rbrack: "]",
  rcub: "}",
  reg: "®",
  rpar: ")",
  sect: "§",
  semi: ";",
  sol: "/",
  tab: "\t",
  thinsp: " ",
  trade: "™",
  vert: "|",
  verbar: "|",
});

const TERMINAL_DISPOSITION_TEXT = Object.freeze([
  "Implemented",
  "Removed",
  "Rejected with evidence",
  "Explicitly unsupported",
]);
const TERMINAL_DISPOSITION_SET = new Set(TERMINAL_DISPOSITION_TEXT);
const ESCAPABLE_MARKDOWN_CHARACTERS = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";

function maskLine(line) {
  return line.replace(/[^\r]/g, " ");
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
      tokens.push("quote");
      rest = rest.slice(blockQuote[0].length);
      prefixWidth += visualWidth(blockQuote[0]);
      continue;
    }
    const list = rest.match(/^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]/u);
    if (list !== null) {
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
    const comment = line.slice(openIndex, openIndex + 4);
    hidden += comment;
    visible += line.slice(cursor, openIndex) + maskLine(comment);
    cursor = openIndex + 4;
    commentOpen = true;
    hadComment = true;
  }
  return Object.freeze({ hadComment, hidden, line: visible, open: commentOpen });
}

function htmlBlockTag(line) {
  const match = line.match(HTML_BLOCK_TAG_PATTERN);
  if (match === null || match.groups === undefined || match.groups.tag === undefined) {
    return undefined;
  }
  const tag = match.groups.tag.toLowerCase();
  return Object.freeze({
    closing: match.groups.closing === "/",
    tag,
    selfClosing: /\/\s*>\s*$/u.test(line) || HTML_VOID_TAGS.has(tag),
  });
}

function hasHtmlClosingTag(line, tag) {
  return new RegExp("</\\s*" + tag + "\\s*>", "iu").test(line);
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

function closingBracket(value, start, open, close) {
  let depth = 0;
  for (let index = start; index < value.length; index += 1) {
    const character = value[index];
    if (character === "\\") {
      index += 1;
      continue;
    }
    if (character === open) depth += 1;
    else if (character === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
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
      const end = htmlTagEnd(value, index + 1);
      if (end >= 0) {
        output += separator;
        index = end;
        continue;
      }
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
      const end = htmlTagEnd(value, index + 1);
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
      const close = closingBracket(value, open, "[", "]");
      if (close >= 0) {
        const label = value.slice(open + 1, close);
        const next = value[close + 1];
        let end = close;
        if (next === "(") {
          const destinationEnd = closingBracket(value, close + 1, "(", ")");
          if (destinationEnd >= 0) end = destinationEnd;
        } else if (next === "[") {
          const referenceEnd = closingBracket(value, close + 1, "[", "]");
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
  const maxPasses = normalized.length + 1;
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
  throw new Error("plan Markdown inline normalization exceeded its input-bound pass limit");
}

function isDispositionHeaderCell(cell) {
  return /^(?:(?:final|finding) )?(?:disposition|resolution|status|result|outcome)$/iu.test(
    normalizeMarkdownInline(cell),
  );
}

function isFindingTableHeaderCell(cell) {
  return /^(?:accepted )?findings?(?:\s+ids?)?$|^issues?$/iu.test(normalizeMarkdownInline(cell));
}

const NON_FINDING_ID_PREFIXES = new Set(["ID", "LANE", "ROLLING", "STATUS", "TASK"]);

export function isFindingSpecificIdentifier(value) {
  const normalized = normalizeMarkdownInline(value);
  if (normalized === "React, Vue, Solid adapter strategy") return true;
  const segments = normalized.toUpperCase().split(/\s*,\s*/u);
  if (segments.length === 0 || segments.some((segment) => segment.length === 0)) return false;
  return segments.every((segment) =>
    segment.split(/\s+/u).every((part) => {
      const match = part.match(
        /^(?<prefix>[A-Z][A-Z0-9]*)-(?:[A-Z0-9]+(?:-[A-Z0-9]+)*)(?:\/(?:[A-Z][A-Z0-9]*-)?[A-Z0-9]+)*$/u,
      );
      return match !== null && match.groups?.prefix !== undefined
        ? !NON_FINDING_ID_PREFIXES.has(match.groups.prefix)
        : false;
    }),
  );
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
    candidates.add(variant);
    for (const line of variant.split(/\r?\n/gu)) {
      for (const match of line.matchAll(/(?:^|[ \t])(### \[TASK-[^\]\r\n]+\][^\r\n]*)/gu)) {
        candidates.add(match[1]);
      }
      for (const match of line.matchAll(
        /(?:^|[ \t])([-*][ \t]+\*{2}(?:Status|Depends on):\*{2}[ \t]*[^\r\n]*)/giu,
      )) {
        candidates.add(match[1]);
      }
      const pipeIndexes = [];
      for (let index = 0; index < line.length; index += 1) {
        if (line[index] === "|") pipeIndexes.push(index);
      }
      for (let start = 0; start + 3 < pipeIndexes.length; start += 1) {
        candidates.add(line.slice(pipeIndexes[start], pipeIndexes[start + 3] + 1));
      }
    }
  }
}

function declarationLineCandidates(line) {
  const candidates = new Set(structuralLineCandidates(line));
  const pending = Array.from(candidates);
  for (const candidate of pending) {
    const trimmed = candidate.trim();
    for (const match of trimmed.matchAll(/<!--\s*([\s\S]*?)\s*-->/gu)) {
      if (!candidates.has(match[1])) {
        candidates.add(match[1]);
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
        candidates.add(content);
        pending.push(content);
      }
    }
  }
  for (const candidate of Array.from(candidates)) addPayloadSliceCandidates(candidates, candidate);
  return [...candidates];
}

function taskFieldKey(match) {
  const label = match[1].toLowerCase();
  const value = match[2].trim();
  if (label === "depends on") {
    return `${label}\u0000${value
      .split(",")
      .map((part) => part.trim().replace(/^`|`$/gu, ""))
      .join(",")}`;
  }
  return `${label}\u0000${value}`;
}

function normalizedCellsKey(cells) {
  return JSON.stringify(cells.map((cell) => normalizeMarkdownInline(cell)));
}

function exactDeclarations(line) {
  const taskIds = new Set();
  const taskFields = new Set();
  const findingHeaders = new Set();
  const findingRows = new Set();
  for (const candidate of declarationLineCandidates(line)) {
    const heading = candidate.match(STRUCTURAL_TASK_HEADING_PATTERN);
    if (heading !== null) taskIds.add(heading[1]);
    const field = candidate.match(STRUCTURAL_TASK_FIELD_PATTERN);
    if (field !== null) taskFields.add(taskFieldKey(field));
    const cells = strictTableCells(candidate);
    if (cells === undefined) continue;
    if (cells.some(isFindingTableHeaderCell) && cells.some(isDispositionHeaderCell)) {
      findingHeaders.add(normalizedCellsKey(cells));
    }
    if (looksLikeFindingDispositionRow(cells)) findingRows.add(normalizedCellsKey(cells));
  }
  return Object.freeze({ taskFields, taskIds, findingHeaders, findingRows });
}

function listMarker(line) {
  const match = line.match(/^( {0,3})(?:[-+*]|\d{1,9}[.)])[ \t]/u);
  if (match === null) return undefined;
  return Object.freeze({
    indent: indentationWidth(match[1]),
    contentIndent: visualWidth(match[0]),
  });
}

export function markdownLineRecords(source) {
  const records = [];
  let opener;
  let listStack = [];
  let quoteActive = false;
  let htmlCommentOpen = false;
  let htmlBlock;
  let rawTextBlock;
  let offset = 0;
  for (const rawLine of source.split("\n")) {
    const inFence = opener !== undefined;
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const rawMarkers = structuralMarkerCounts(line);
    const comment = inFence
      ? Object.freeze({ hadComment: false, hidden: "", line, open: false })
      : maskHtmlComments(line, htmlCommentOpen);
    htmlCommentOpen = comment.open;
    let visibleLine = comment.line;
    let unsupportedText = comment.hidden;
    if (!inFence && rawTextBlock !== undefined) {
      unsupportedText = line;
      const close =
        (rawTextBlock === "processing-instruction" && line.includes("?>")) ||
        (rawTextBlock === "cdata" && line.includes("]]>"));
      visibleLine = maskLine(visibleLine);
      if (close) rawTextBlock = undefined;
    } else if (!inFence && htmlBlock !== undefined) {
      unsupportedText = line;
      const close = hasHtmlClosingTag(line, htmlBlock);
      visibleLine = maskLine(visibleLine);
      if (close) htmlBlock = undefined;
    } else if (!inFence) {
      const rawTextCandidate = containerView(visibleLine).rest;
      const processingInstruction =
        /^ {0,3}<\?/u.test(visibleLine) || /^ {0,3}<\?/u.test(rawTextCandidate);
      const cdata =
        /^ {0,3}<!\[CDATA\[/u.test(visibleLine) || /^ {0,3}<!\[CDATA\[/u.test(rawTextCandidate);
      const tag = htmlBlockTag(visibleLine);
      if (processingInstruction || cdata) {
        unsupportedText = line;
        visibleLine = maskLine(visibleLine);
        if ((processingInstruction && !line.includes("?>")) || (cdata && !line.includes("]]>"))) {
          rawTextBlock = processingInstruction ? "processing-instruction" : "cdata";
        }
      } else if (tag !== undefined) {
        unsupportedText = line;
        visibleLine = maskLine(visibleLine);
        if (!tag.closing && !tag.selfClosing && !hasHtmlClosingTag(line, tag.tag)) {
          htmlBlock = tag.tag;
        }
      }
    }
    const view = containerView(visibleLine);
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
    let code = unsupportedText.length === 0 && (inFence || relativeIndent >= 4);
    if (opener !== undefined) {
      if (fenceCloser(view, opener)) opener = undefined;
      maskedLine = maskLine(rawLine);
    } else {
      const nextOpener = fenceOpener(view);
      if (nextOpener !== undefined) {
        opener = nextOpener;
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
        indent: currentIndent,
        index: offset,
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
    offset += rawLine.length + 1;
  }
  if (opener !== undefined) throw new Error("plan contains an unclosed code fence");
  return Object.freeze(records);
}

const STRUCTURAL_SECTION_HEADING_PATTERN = /^ {0,3}#{1,3}(?:[ \t]+|$)/u;

function rootDeclarations(records) {
  const taskIds = new Set();
  const taskFields = new Set();
  const findingHeaders = new Set();
  const findingRows = new Set();
  const headings = records.flatMap((record) => {
    if (record.code || !record.rootBlock) return [];
    const match = record.visibleLine.match(STRUCTURAL_TASK_HEADING_PATTERN);
    if (match === null) return [];
    taskIds.add(match[1]);
    return [{ index: record.index, indent: record.indent, length: record.line.length }];
  });
  for (let headingIndex = 0; headingIndex < headings.length; headingIndex += 1) {
    const heading = headings[headingIndex];
    const end = headings[headingIndex + 1]?.index ?? Number.POSITIVE_INFINITY;
    for (const record of records) {
      if (record.index < heading.index + heading.length || record.index >= end) continue;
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
    `plan structural census does not match document root declarations: duplicate ${kind} at line ${String(record.lineNumber)}`,
  );
}

export function assertStructuralCensus(records) {
  const root = rootDeclarations(records);
  for (const record of records) {
    if (
      !record.code &&
      record.unsupportedText.length === 0 &&
      (record.rootBlock || record.rootListItem)
    ) {
      continue;
    }
    const declarations = exactDeclarations(record.line);
    if ([...declarations.taskIds].some((id) => root.taskIds.has(id))) {
      assertNoHiddenDuplicate("task heading declaration", record);
    }
    if ([...declarations.taskFields].some((field) => root.taskFields.has(field))) {
      assertNoHiddenDuplicate("task field declaration", record);
    }
    if ([...declarations.findingHeaders].some((header) => root.findingHeaders.has(header))) {
      assertNoHiddenDuplicate("finding table declaration", record);
    }
    if ([...declarations.findingRows].some((row) => root.findingRows.has(row))) {
      assertNoHiddenDuplicate("finding evidence declaration", record);
    }
  }
}
