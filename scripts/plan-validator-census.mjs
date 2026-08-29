import { MAX_TABLE_ROWS } from "./plan-validator-bounds.mjs";

const STRUCTURAL_TASK_HEADING_PATTERN = /^ {0,3}### \[(TASK-[^\]\r\n]+)\][^\r\n]*$/u;
const STRUCTURAL_TASK_FIELD_PATTERN =
  /^ {0,3}[-*][ \t]+\*{2}(Status|Depends on|Owner):\*{2}[ \t]*([^\r\n]*)$/iu;
const STRUCTURAL_SECTION_HEADING_PATTERN = /^ {0,3}#{1,3}(?:[ \t]+|$)/u;

export function rootDeclarations(
  records,
  {
    isDispositionHeaderCell,
    isFindingTableHeaderCell,
    looksLikeFindingDispositionRow,
    normalizedCellsKey,
    strictTableCells,
    taskFieldKey,
  },
) {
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
