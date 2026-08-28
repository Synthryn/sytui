const FENCE_OPENER_PATTERN = /^( {0,3})(\x60{3,}|~{3,})(.*)$/u;
const FENCE_CLOSER_PATTERN = /^( {0,3})(\x60{3,}|~{3,})[ \t]*$/u;
const STRUCTURAL_TASK_HEADING_PATTERN = /### \[(TASK-[^\]\r\n]+)\]/gu;
const STRUCTURAL_TASK_FIELD_PATTERN =
  /(?:^|[ \t])(?:[-+*]|\d{1,9}[.)])?[ \t]*\*{0,2}(Status|Depends on):\*{0,2}(?=[ \t]|$)/giu;
const HTML_BLOCK_TAG_PATTERN =
  /^ {0,3}<(?<closing>\/)?(?<tag>address|article|aside|base|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|nav|ol|p|pre|script|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[ \t/>]|$)/iu;
const HTML_VOID_TAGS = new Set(["base", "col", "hr", "link", "meta", "track"]);
const RELEASE_EVIDENCE_TOKEN_PATTERN =
  /\b(?:TASK-\d{3}[A-Z]*|(?:EXTRA|AUDIT|PERF|INP|DGF|INT|VIS|LC|CAT|F)-[A-Z0-9/-]+|ID|Status|Depends on|Findings?|Final disposition|Disposition|Resolution|Owning tasks|Implemented|Removed|Rejected with evidence|Explicitly unsupported)\b/iu;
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

export function normalizeMarkdownInline(value) {
  let normalized = value.trim();
  let previous;
  do {
    previous = normalized;
    normalized = normalized
      .replace(/!\[([^\]\r\n]*)\]\([^)\r\n]*\)/gu, "$1")
      .replace(/!\[([^\]\r\n]*)\]\s*\[[^\]\r\n]*\]/gu, "$1")
      .replace(/\x60([^\x60\r\n]*)\x60/gu, "$1")
      .replace(/\[([^\]\r\n]+)\]\([^)\r\n]*\)/gu, "$1")
      .replace(/\[([^\]\r\n]+)\]\s*\[[^\]\r\n]*\]/gu, "$1")
      .replace(/<((?:https?:\/\/|mailto:)[^>\r\n]+)>/giu, "$1")
      .replace(/<img\b[^>]*\balt\s*=\s*(["'])([^"']*)\1[^>]*>/giu, "$2")
      .replace(/<[^>\r\n]+>/gu, "")
      .replace(/(\*{1,2}|_{1,2}|~{2})([^*_~\r\n]+)\1/gu, "$2");
    normalized = decodeHtmlCharacterReferences(normalized);
  } while (normalized !== previous);
  return normalized
    .replace(/[\u2010-\u2015\u2212]/gu, "-")
    .replace(/[*_~]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function isFindingHeaderCell(cell) {
  return /^(?:accepted )?findings?(?:\s+ids?)?$|^issues?$|^id$/iu.test(
    normalizeMarkdownInline(cell),
  );
}

function isDispositionHeaderCell(cell) {
  return /^(?:(?:final|finding) )?(?:disposition|resolution|status|result|outcome)$/iu.test(
    normalizeMarkdownInline(cell),
  );
}

function structuralFieldCounts(line) {
  const counts = { dependencies: 0, statuses: 0 };
  for (const match of line.matchAll(STRUCTURAL_TASK_FIELD_PATTERN)) {
    if (match[1].toLowerCase() === "status") counts.statuses += 1;
    else counts.dependencies += 1;
  }
  return counts;
}

function canonicalTableMarkerCount(line) {
  let count = 0;
  for (const segment of line.split(/<!--|-->/u)) {
    const candidates = [segment, containerView(segment).rest];
    for (const candidate of candidates) {
      const cells = strictTableCells(candidate);
      if (
        cells !== undefined &&
        cells.some(isFindingHeaderCell) &&
        cells.some(isDispositionHeaderCell)
      ) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

function structuralMarkerCounts(line) {
  const fields = structuralFieldCounts(line);
  return Object.freeze({
    canonicalTables: canonicalTableMarkerCount(line),
    dependencies: fields.dependencies,
    statuses: fields.statuses,
    taskHeadings: [...line.matchAll(STRUCTURAL_TASK_HEADING_PATTERN)].length,
  });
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
    if (!inFence && htmlBlock !== undefined) {
      unsupportedText = line;
      const close = hasHtmlClosingTag(line, htmlBlock);
      visibleLine = maskLine(visibleLine);
      if (close) htmlBlock = undefined;
    } else if (!inFence) {
      const tag = htmlBlockTag(visibleLine);
      if (tag !== undefined) {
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

export function assertStructuralCensus(records) {
  for (const record of records) {
    if (record.code) continue;
    const raw = record.rawMarkers;
    const visible = structuralMarkerCounts(record.visibleLine);
    const markerKinds = [
      ["task heading", raw.taskHeadings, visible.taskHeadings],
      ["status", raw.statuses, visible.statuses],
      ["dependency", raw.dependencies, visible.dependencies],
      ["canonical table", raw.canonicalTables, visible.canonicalTables],
    ];
    for (const [kind, rawCount, visibleCount] of markerKinds) {
      if (rawCount !== visibleCount) {
        throw new Error(
          "plan " + kind + " declaration is hidden or masked at line " + String(record.lineNumber),
        );
      }
    }
    if (raw.taskHeadings > 0 && !record.rootBlock) {
      throw new Error(
        "plan task heading is not at document root at line " + String(record.lineNumber),
      );
    }
    if (raw.statuses > 0 && !record.rootListItem) {
      throw new Error(
        "plan task status is not at document root at line " + String(record.lineNumber),
      );
    }
    if (raw.dependencies > 0 && !record.rootListItem) {
      throw new Error(
        "plan task dependency is not at document root at line " + String(record.lineNumber),
      );
    }
    if (raw.canonicalTables > 0 && !record.rootBlock) {
      throw new Error(
        "plan canonical finding disposition table is not at document root at line " +
          String(record.lineNumber),
      );
    }
    const unsupportedEvidence = normalizeMarkdownInline(record.unsupportedText);
    if (
      record.unsupportedText.length > 0 &&
      (RELEASE_EVIDENCE_TOKEN_PATTERN.test(record.unsupportedText) ||
        RELEASE_EVIDENCE_TOKEN_PATTERN.test(unsupportedEvidence))
    ) {
      throw new Error(
        "plan release evidence is in an unsupported HTML context at line " +
          String(record.lineNumber),
      );
    }
  }
}
