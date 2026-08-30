import {
  htmlTagBoundaryEnds,
  MAX_DECLARATION_CANDIDATE_BYTES,
  MAX_DECLARATION_CANDIDATES,
  MAX_DECLARATION_BOUNDARY_CANDIDATES,
  MAX_DECLARATION_WINDOW,
  MAX_INLINE_NESTING,
} from "./plan-validator-bounds.mjs";

const RAW_PAYLOAD_SUFFIX_CHARACTERS = "\"'`)/\\]}.,;:!?";
const declarationCandidateBytes = new WeakMap();

function stripRawHtmlTagsWithMap(value, { removeComments = false } = {}) {
  const tagBoundaries = htmlTagBoundaryEnds(value);
  const output = [];
  const mapping = [];
  const gaps = [];
  const remove = (start, end, kind) =>
    gaps.push({ index: output.length, kind, sourceEnd: end, sourceStart: start });
  const append = (index) => {
    output.push(value[index]);
    mapping.push({ end: index + 1, start: index });
  };
  for (let index = 0; index < value.length; index += 1) {
    if (value.startsWith("<!--", index)) {
      if (removeComments) {
        const close = value.indexOf("-->", index + 4);
        const end = close < 0 ? value.length : close + 3;
        remove(index, end, "comment");
        index = end - 1;
      } else {
        remove(index, index + 4, "comment-open");
        index += 3;
      }
      continue;
    }
    if (value.startsWith("-->", index)) {
      remove(index, index + 3, "comment-close");
      index += 2;
      continue;
    }
    if (value.startsWith("<![CDATA[", index)) {
      remove(index, index + 9, "cdata-open");
      index += 8;
      continue;
    }
    if (value.startsWith("]]>", index)) {
      remove(index, index + 3, "cdata-close");
      index += 2;
      continue;
    }
    if (value.startsWith("<?", index)) {
      let cursor = index + 2;
      while (cursor < value.length && /[A-Za-z0-9_.:-]/u.test(value[cursor] ?? "")) {
        cursor += 1;
      }
      remove(index, cursor, "processing-instruction-open");
      index = cursor - 1;
      continue;
    }
    if (value.startsWith("?>", index)) {
      remove(index, index + 2, "processing-instruction-close");
      index += 1;
      continue;
    }
    if (value[index] === "<") {
      if (value.startsWith("<!", index)) {
        let cursor = index + 2;
        while (cursor < value.length && /[A-Za-z]/u.test(value[cursor] ?? "")) cursor += 1;
        remove(index, cursor, "declaration-open");
        index = cursor - 1;
        continue;
      }
      const end = tagBoundaries?.[index + 1] ?? -1;
      if (end >= 0) {
        remove(index, end + 1, value.startsWith("</", index) ? "tag-close" : "tag-open");
        index = end;
        continue;
      }
    }
    append(index);
  }
  return Object.freeze({
    gaps: Object.freeze(gaps.map((gap) => Object.freeze(gap))),
    mapping: Object.freeze(mapping.map((span) => Object.freeze(span))),
    text: output.join(""),
  });
}

function remapGapIndices(mapping, gaps) {
  let mappingIndex = 0;
  return gaps.map((gap) => {
    while (mappingIndex < mapping.length) {
      const span = mapping[mappingIndex];
      if (span === undefined || span.start >= gap.sourceEnd) break;
      mappingIndex += 1;
    }
    return Object.freeze({ ...gap, index: mappingIndex });
  });
}

function decodeMappedHtmlCharacterReferences(mapped, decodeHtmlCharacterReferences) {
  const expression = /&(?:#(?:[xX][0-9A-Fa-f]+|[0-9]+)|[A-Za-z][A-Za-z0-9]+);?/gu;
  const output = [];
  const mapping = [];
  let cursor = 0;
  const append = (text, sourceMapping) => {
    for (let index = 0; index < text.length; index += 1) {
      output.push(text[index]);
      const span = sourceMapping[index] ?? sourceMapping.at(-1);
      if (span !== undefined) mapping.push(span);
    }
  };
  for (const match of mapped.text.matchAll(expression)) {
    const start = match.index;
    const entity = match[0];
    append(mapped.text.slice(cursor, start), mapped.mapping.slice(cursor, start));
    const decoded = decodeHtmlCharacterReferences(entity);
    const sourceStart = mapped.mapping[start]?.start ?? start;
    const sourceEnd = mapped.mapping[start + entity.length - 1]?.end ?? sourceStart;
    append(decoded, [{ end: sourceEnd, start: sourceStart }]);
    cursor = start + entity.length;
  }
  append(mapped.text.slice(cursor), mapped.mapping.slice(cursor));
  const remappedGaps = remapGapIndices(mapping, mapped.gaps);
  return Object.freeze({
    gaps: Object.freeze(remappedGaps),
    mapping: Object.freeze(mapping),
    text: output.join(""),
  });
}

function rawHtmlPayloadBodies(value) {
  const bodies = [];
  for (const [opening, closing, offset] of [
    ["<!--", "-->", 4],
    ["<![CDATA[", "]]>", 9],
  ]) {
    let cursor = 0;
    while (cursor < value.length) {
      const start = value.indexOf(opening, cursor);
      if (start < 0) break;
      const end = value.indexOf(closing, start + offset);
      if (end < 0) break;
      bodies.push(value.slice(start + offset, end));
      cursor = end + closing.length;
    }
  }
  let cursor = 0;
  while (cursor < value.length) {
    const start = value.indexOf("<?", cursor);
    if (start < 0) break;
    const end = value.indexOf("?>", start + 2);
    if (end < 0) break;
    let bodyStart = start + 2;
    while (bodyStart < end && /[A-Za-z0-9_.:-]/u.test(value[bodyStart] ?? "")) bodyStart += 1;
    bodies.push(value.slice(bodyStart, end));
    cursor = end + 2;
  }
  return bodies;
}

export function rawHtmlPayloadVariants(
  value,
  { decodeHtmlCharacterReferences, inlineRenderedText, maskPayloadDelimiters },
) {
  const stripped = stripRawHtmlTagsWithMap(value);
  const rendered = stripRawHtmlTagsWithMap(value, { removeComments: true });
  const variants = new Map();
  const add = (text, gaps = []) => {
    const previous = variants.get(text);
    if (previous === undefined || (previous.gaps.length === 0 && gaps.length > 0)) {
      variants.set(text, Object.freeze({ gaps: Object.freeze(gaps), text }));
    }
  };
  add(value);
  add(maskPayloadDelimiters(value, " "));
  add(maskPayloadDelimiters(value, "\n"));
  add(stripped.text, stripped.gaps);
  add(rendered.text, rendered.gaps);
  add(inlineRenderedText(value));
  const decodedStripped = decodeMappedHtmlCharacterReferences(
    stripped,
    decodeHtmlCharacterReferences,
  );
  const decodedRendered = decodeMappedHtmlCharacterReferences(
    rendered,
    decodeHtmlCharacterReferences,
  );
  add(decodedStripped.text, decodedStripped.gaps);
  add(decodedRendered.text, decodedRendered.gaps);
  add(decodeHtmlCharacterReferences(inlineRenderedText(value)));
  for (const body of rawHtmlPayloadBodies(value)) {
    const bodyStripped = stripRawHtmlTagsWithMap(body);
    const bodyRendered = stripRawHtmlTagsWithMap(body, { removeComments: true });
    add(body);
    add(maskPayloadDelimiters(body, " "));
    add(bodyStripped.text, bodyStripped.gaps);
    add(bodyRendered.text, bodyRendered.gaps);
    add(inlineRenderedText(body));
    const decodedBodyStripped = decodeMappedHtmlCharacterReferences(
      bodyStripped,
      decodeHtmlCharacterReferences,
    );
    const decodedBodyRendered = decodeMappedHtmlCharacterReferences(
      bodyRendered,
      decodeHtmlCharacterReferences,
    );
    add(decodedBodyStripped.text, decodedBodyStripped.gaps);
    add(decodedBodyRendered.text, decodedBodyRendered.gaps);
    add(decodeHtmlCharacterReferences(inlineRenderedText(body)));
  }
  return [...variants.values()];
}

export function mappedDeclarationMatches(line, gaps, lineOffset, pattern) {
  const starts = [
    ...new Set([
      0,
      ...gaps
        .map((gap) => gap.index - lineOffset)
        .filter((index) => index >= 0 && index < line.length),
    ]),
  ].toSorted((left, right) => left - right);
  if (starts.length - 1 > MAX_DECLARATION_BOUNDARY_CANDIDATES) {
    throw new Error(
      `plan declaration parsing exceeds maximum boundary candidate count of ${String(MAX_DECLARATION_BOUNDARY_CANDIDATES)}`,
    );
  }
  const matches = [];
  const seen = new Set();
  for (const segmentStart of starts) {
    for (const match of line.slice(segmentStart).matchAll(pattern)) {
      const start = segmentStart + match.index + match[0].length - match[1].length;
      const key = `${String(start)}\u0000${match[1]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      matches.push(Object.freeze({ match, start }));
    }
  }
  return Object.freeze(matches);
}

export function addDeclarationCandidate(candidates, value) {
  if (candidates.has(value)) return;
  const bytes = Buffer.byteLength(value, "utf8");
  const candidateBytes = declarationCandidateBytes.get(candidates) ?? 0;
  if (candidateBytes + bytes > MAX_DECLARATION_CANDIDATE_BYTES) {
    throw new Error(
      `plan declaration parsing exceeds maximum candidate bytes of ${String(MAX_DECLARATION_CANDIDATE_BYTES)}`,
    );
  }
  if (candidates.size >= MAX_DECLARATION_CANDIDATES) {
    throw new Error(
      `plan declaration parsing exceeds maximum candidate count of ${String(MAX_DECLARATION_CANDIDATES)}`,
    );
  }
  candidates.add(value);
  declarationCandidateBytes.set(candidates, candidateBytes + bytes);
}

export function addRawDeclarationCandidates(candidates, value, start) {
  const windowEnd = Math.min(value.length, start + MAX_DECLARATION_WINDOW);
  let boundary = windowEnd;
  const tagBoundaries = htmlTagBoundaryEnds(value);
  for (let index = start; index < windowEnd; index += 1) {
    if (
      value.startsWith("-->", index) ||
      value.startsWith("]]>", index) ||
      value.startsWith("?>", index)
    ) {
      boundary = index;
      break;
    }
    if (value[index] === "<") {
      const tagEnd = tagBoundaries?.[index + 1] ?? -1;
      if (tagEnd >= 0) {
        boundary = index;
        break;
      }
    } else if (value[index] === ">") {
      boundary = index;
      break;
    }
  }
  if (boundary > start) addRawPayloadCandidates(candidates, value.slice(start, boundary));
}

export function addRawTableCandidates(candidates, line) {
  const pipeIndexes = [];
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === "|") pipeIndexes.push(index);
  }
  if (pipeIndexes.length < 3) return;
  const start = pipeIndexes[0];
  const end = pipeIndexes.at(-1);
  if (start === undefined || end === undefined) return;
  const row = line.slice(start, end + 1);
  if (row.length > MAX_DECLARATION_WINDOW) {
    throw new Error(
      `plan declaration table row exceeds maximum width of ${String(MAX_DECLARATION_WINDOW)} characters`,
    );
  }
  addRawPayloadCandidates(candidates, row);
}

export function addRawPayloadCandidates(candidates, value, { bounded = false } = {}) {
  const trimmed = value.trimEnd();
  const current = bounded ? trimmed.slice(0, MAX_DECLARATION_WINDOW) : trimmed;
  addDeclarationCandidate(candidates, current);
  const stripped = stripRawPayloadSuffix(current);
  if (stripped !== current) addDeclarationCandidate(candidates, stripped);
}

export function stripRawPayloadSuffix(value) {
  const result = value.trim();
  let end = result.length;
  for (let pass = 0; pass < MAX_INLINE_NESTING; pass += 1) {
    while (end > 0 && /[ \t]/u.test(result[end - 1] ?? "")) end -= 1;
    if (end === 0) return "";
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
    return result.slice(0, end).trimEnd();
  }
  throw new Error(
    `plan declaration suffix normalization exceeded its depth limit of ${String(MAX_INLINE_NESTING)}`,
  );
}
