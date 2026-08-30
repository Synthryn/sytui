import { MAX_TABLE_ROWS } from "./plan-validator-bounds.mjs";

const STRUCTURAL_TASK_HEADING_PATTERN = /^ {0,3}### \[(TASK-[^\]\r\n]+)\][^\r\n]*$/u;
const STRUCTURAL_TASK_FIELD_PATTERN =
  /^ {0,3}[-*][ \t]+\*{2}(Status|Depends on|Owner):\*{2}[ \t]*([^\r\n]*)$/iu;
const STRUCTURAL_SECTION_HEADING_PATTERN = /^ {0,3}#{1,3}(?:[ \t]+|$)/u;
const STRUCTURAL_FINDING_START_PATTERN =
  /^ {0,3}(?:[-*][ \t]+)?\*{0,2}(?:ID|Finding|Accepted finding)\s*:\s*\*{0,2}([^\r\n]*)$/iu;
const STRUCTURAL_FINDING_FIELD_PATTERN =
  /^ {0,3}(?:[-*][ \t]+)?\*{0,2}(?:Final disposition|Disposition|Resolution|Finding status)\s*:\s*\*{0,2}([^\r\n]*)$/iu;
const ROOT_REVIEWER_SEVERITY_PATTERN = /^ {0,3}(?:[-*][ \t]+)?\*{0,2}Severity\s*:/iu;
const LITERAL_REVIEWER_SEVERITY_PATTERN =
  /^ {0,3}(?:[-*][ \t]+)?\*{0,2}Severity\s*:\s*\*{0,2}P[0-9]+\s*\*{0,2}\s*$/iu;

export function literalTaskFieldKey(match) {
  return `${match[1]}\u0000${match[2].trim()}`;
}

export function literalCellsKey(cells) {
  return JSON.stringify(cells);
}

export function exactDeclarations(
  line,
  {
    declarationLineCandidates,
    isDispositionHeaderCell,
    isFindingTableHeaderCell,
    literalCellsKey: literalCellsKeyFn,
    literalTaskFieldKey: literalTaskFieldKeyFn,
    looksLikeFindingDispositionRow,
    normalizeMarkdownInline,
    normalizeReviewer = true,
    rawHtml = false,
    reviewerSeverityDeclarationFromLine,
    strictTableCells,
    stripRawPayloadSuffix,
    taskFieldKey,
    literal = false,
  },
) {
  const taskIds = new Set();
  const taskFields = new Set();
  const findingStarts = new Set();
  const findingFields = new Set();
  const findingHeaders = new Set();
  const findingRows = new Set();
  const reviewerSeverities = new Set();
  for (const candidate of declarationLineCandidates(line, { literal, rawHtml })) {
    const variants = literal
      ? [candidate]
      : [candidate, normalizeMarkdownInline(candidate)].filter(
          (variant, index, all) => all.indexOf(variant) === index,
        );
    for (const variant of variants) {
      const heading = variant.match(/^ {0,3}### \[([^\]\r\n]+)\][^\r\n]*$/u);
      if (heading !== null) {
        const taskId = literal ? heading[1] : normalizeMarkdownInline(heading[1]);
        if (taskId.length > 0) taskIds.add(taskId);
      }
      const field = variant.match(STRUCTURAL_TASK_FIELD_PATTERN);
      if (field !== null) {
        if (literal) {
          taskFields.add(literalTaskFieldKeyFn(field));
        } else {
          taskFields.add(taskFieldKey(field));
          taskFields.add(
            taskFieldKey({
              1: field[1],
              2: stripRawPayloadSuffix(field[2]),
            }),
          );
        }
      }
      const findingStart = variant.match(STRUCTURAL_FINDING_START_PATTERN);
      if (findingStart !== null) findingStarts.add(normalizeMarkdownInline(findingStart[1]));
      const findingField = variant.match(STRUCTURAL_FINDING_FIELD_PATTERN);
      if (findingField !== null) findingFields.add(normalizeMarkdownInline(findingField[1]));
      if (
        (literal && LITERAL_REVIEWER_SEVERITY_PATTERN.test(variant)) ||
        (!literal &&
          (ROOT_REVIEWER_SEVERITY_PATTERN.test(variant) ||
            (normalizeReviewer && reviewerSeverityDeclarationFromLine(variant) !== undefined)))
      ) {
        reviewerSeverities.add("reviewer");
      }
      const cells = strictTableCells(variant);
      if (cells === undefined) continue;
      if (literal) {
        findingHeaders.add(literalCellsKeyFn(cells));
        findingRows.add(literalCellsKeyFn(cells));
        continue;
      }
      if (cells.some(isFindingTableHeaderCell) && cells.some(isDispositionHeaderCell)) {
        findingHeaders.add(JSON.stringify(cells.map((cell) => normalizeMarkdownInline(cell))));
      }
      if (looksLikeFindingDispositionRow(cells)) {
        findingRows.add(JSON.stringify(cells.map((cell) => normalizeMarkdownInline(cell))));
      }
    }
  }
  return Object.freeze({
    findingFields,
    findingHeaders,
    findingRows,
    findingStarts,
    reviewerSeverities,
    taskFields,
    taskIds,
  });
}

export function rootDeclarations(
  records,
  {
    isDispositionHeaderCell,
    isFindingTableHeaderCell,
    looksLikeFindingDispositionRow,
    normalizedCellsKey,
    strictTableCells,
    literalCellsKey: literalCellsKeyFn,
    literalTaskFieldKey: literalTaskFieldKeyFn,
    taskFieldKey,
  },
) {
  const taskIds = new Set();
  const taskFields = new Set();
  const literalTaskFields = new Set();
  const findingHeaders = new Set();
  const findingRows = new Set();
  const literalFindingHeaders = new Set();
  const literalFindingRows = new Set();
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
      if (field !== null) {
        taskFields.add(taskFieldKey(field));
        literalTaskFields.add(literalTaskFieldKeyFn(field));
      }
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
    literalFindingHeaders.add(literalCellsKeyFn(cells));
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
        literalFindingRows.add(literalCellsKeyFn(rowCells));
      }
    }
  }
  return Object.freeze({
    findingHeaders,
    findingRows,
    literalFindingHeaders,
    literalFindingRows,
    literalTaskFields,
    taskFields,
    taskIds,
  });
}
