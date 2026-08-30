#!/usr/bin/env node

import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  assertStructuralCensus,
  isFindingSpecificIdentifier,
  markdownLineRecords,
  normalizeMarkdownInline,
  reviewerSeverityFromLine,
} from "./plan-validator-markdown.mjs";
import {
  MAX_INLINE_NESTING,
  MAX_PLAN_FILE_BYTES,
  MAX_PLAN_LINE_LENGTH,
  MAX_PLAN_LINES,
  MAX_PLAN_TASKS,
  MAX_REVIEWER_BLOCK_LINES,
  MAX_TABLE_ROWS,
} from "./plan-validator-bounds.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLAN_FILE = "PLAN.md";
const TASK_ID_PATTERN = /^TASK-\d{3}[A-Z]*$/u;
const TASK_HEADING_PATTERN = /^ {0,3}### \[(TASK-[^\]\r\n]+)\][^\r\n]*$/u;
const TASK_FIELD_PATTERN = /^ {0,3}[-*][ \t]+\*\*(Status|Depends on|Owner):\*\*[ \t]*([^\r\n]*)$/u;
const TASK_FIELD_CONTENT_PATTERN =
  /^ {0,3}\*{0,2}(Status|Depends on|Owner):\*{0,2}[ \t]*([^\r\n]*)$/u;
const SECTION_HEADING_PATTERN = /^ {0,3}#{1,3}(?:[ \t]+|$)/u;
const VALID_STATUSES = Object.freeze(["Pending", "In Progress", "Blocked", "Complete"]);
const VALID_STATUS_SET = new Set(VALID_STATUSES);
const CANONICAL_TASK_IDS = Object.freeze([
  "TASK-001",
  "TASK-002",
  "TASK-003",
  "TASK-004",
  "TASK-005",
  "TASK-006",
  "TASK-007",
  "TASK-008",
  "TASK-009",
  "TASK-010",
  "TASK-011",
  "TASK-012",
  "TASK-013",
  "TASK-014",
  "TASK-015",
  "TASK-016",
  "TASK-017",
  "TASK-018",
  "TASK-019",
  "TASK-020",
  "TASK-021",
  "TASK-022",
  "TASK-023",
  "TASK-024",
  "TASK-025",
  "TASK-026",
  "TASK-027",
  "TASK-028",
  "TASK-029",
  "TASK-030",
  "TASK-031",
  "TASK-032",
  "TASK-033",
  "TASK-034",
  "TASK-035",
  "TASK-036",
  "TASK-037",
  "TASK-038",
  "TASK-039",
  "TASK-040",
  "TASK-041",
  "TASK-042",
  "TASK-043",
  "TASK-044",
  "TASK-045",
  "TASK-046",
  "TASK-047",
  "TASK-048",
  "TASK-049",
  "TASK-050",
  "TASK-051",
  "TASK-052",
  "TASK-053",
  "TASK-054",
  "TASK-055",
  "TASK-056",
  "TASK-057",
  "TASK-058",
  "TASK-059",
  "TASK-059A",
  "TASK-059B",
  "TASK-060",
  "TASK-061",
  "TASK-062",
  "TASK-063",
  "TASK-064",
  "TASK-065",
  "TASK-066",
  "TASK-067",
  "TASK-068",
  "TASK-069",
  "TASK-070",
  "TASK-071",
  "TASK-072",
  "TASK-073",
  "TASK-074",
  "TASK-075",
  "TASK-076",
  "TASK-077",
  "TASK-078",
  "TASK-079",
  "TASK-080",
  "TASK-081",
  "TASK-082",
  "TASK-083",
  "TASK-084",
  "TASK-085",
  "TASK-086",
  "TASK-087",
  "TASK-088",
  "TASK-089",
  "TASK-090",
  "TASK-091",
  "TASK-092",
  "TASK-093",
  "TASK-094",
  "TASK-095",
  "TASK-096",
  "TASK-097",
  "TASK-098",
  "TASK-099",
  "TASK-100",
  "TASK-101",
  "TASK-102",
  "TASK-103",
  "TASK-104",
  "TASK-105",
  "TASK-106",
  "TASK-107",
  "TASK-108",
  "TASK-109",
  "TASK-110",
  "TASK-111",
  "TASK-112",
  "TASK-113",
  "TASK-114",
  "TASK-115",
  "TASK-116",
  "TASK-117",
  "TASK-118",
  "TASK-119",
  "TASK-120",
  "TASK-121",
  "TASK-122",
  "TASK-123",
  "TASK-124",
  "TASK-125",
  "TASK-126",
  "TASK-127",
  "TASK-128",
  "TASK-129",
  "TASK-130",
  "TASK-131",
  "TASK-132",
  "TASK-133",
  "TASK-134",
  "TASK-135",
  "TASK-136",
  "TASK-137",
  "TASK-138",
  "TASK-139",
  "TASK-140",
  "TASK-141",
  "TASK-142",
  "TASK-143A",
  "TASK-143B",
  "TASK-143C",
  "TASK-143D",
  "TASK-143E",
  "TASK-143F",
  "TASK-143G",
  "TASK-143",
  "TASK-144",
  "TASK-145",
  "TASK-146",
  "TASK-147",
  "TASK-148",
  "TASK-149",
  "TASK-149A",
  "TASK-149B",
  "TASK-150",
  "TASK-150A",
  "TASK-150B",
  "TASK-150D",
  "TASK-150E",
  "TASK-150F",
  "TASK-150C",
  "TASK-151",
  "TASK-152",
  "TASK-153",
  "TASK-154",
  "TASK-155",
  "TASK-156",
  "TASK-157",
  "TASK-158",
  "TASK-158A",
  "TASK-158B",
  "TASK-159",
  "TASK-160",
  "TASK-161",
  "TASK-162",
  "TASK-163",
  "TASK-164",
  "TASK-165",
  "TASK-166",
  "TASK-167",
  "TASK-168",
  "TASK-169",
]);
const RELEASE_TASK_IDS = CANONICAL_TASK_IDS;
const TERMINAL_DISPOSITIONS = Object.freeze([
  "Implemented",
  "Removed",
  "Rejected with evidence",
  "Explicitly unsupported",
]);
const TERMINAL_DISPOSITION_SET = new Set(TERMINAL_DISPOSITIONS);
const REVIEWER_OWNERSHIP_PATTERN =
  /^ {0,3}(?:[-*][ \t]+)?\*{0,2}(?:Owner|Owning tasks?|Task owner|Owned by)\s*:\s*\*{0,2}\s*(.*?)\s*$/iu;
const CANONICAL_FINDING_ROWS = Object.freeze([
  Object.freeze(["PERF-01, PERF-03", "Implemented", "TASK-076-TASK-083"]),
  Object.freeze(["PERF-02", "Implemented", "TASK-089, TASK-090, TASK-093, TASK-101"]),
  Object.freeze(["PERF-04", "Implemented", "TASK-097-TASK-100"]),
  Object.freeze(["PERF-05", "Implemented", "TASK-069-TASK-075"]),
  Object.freeze(["PERF-06", "Implemented", "TASK-061-TASK-068"]),
  Object.freeze(["PERF-07", "Implemented", "TASK-054, TASK-058, TASK-081"]),
  Object.freeze(["PERF-08/09", "Implemented", "TASK-064, TASK-077, TASK-080"]),
  Object.freeze(["PERF-10", "Implemented", "TASK-074, TASK-100, TASK-113"]),
  Object.freeze(["PERF-11/12", "Implemented", "TASK-022, TASK-083, TASK-144, TASK-167"]),
  Object.freeze(["INP-CRASH, DGF-001", "Implemented", "TASK-008, TASK-087-TASK-095, TASK-106"]),
  Object.freeze([
    "INT-01, INT-04, INT-05",
    "Implemented",
    "TASK-059, TASK-088, TASK-092, TASK-110",
  ]),
  Object.freeze(["INT-02", "Implemented", "TASK-101-TASK-103"]),
  Object.freeze(["INT-03, INT-09, INT-12", "Implemented", "TASK-066, TASK-110, TASK-130"]),
  Object.freeze(["INT-06", "Implemented", "TASK-107"]),
  Object.freeze(["INT-07/08", "Implemented", "TASK-093, TASK-108"]),
  Object.freeze(["INT-10/11", "Implemented", "TASK-124"]),
  Object.freeze(["VIS-01", "Implemented", "TASK-065, TASK-077, TASK-080"]),
  Object.freeze(["VIS-02, VIS-10", "Implemented", "TASK-111, TASK-127, TASK-128"]),
  Object.freeze(["VIS-03/06", "Implemented", "TASK-065, TASK-111, TASK-129"]),
  Object.freeze(["VIS-04, VIS-09, VIS-11", "Implemented", "TASK-111, TASK-128"]),
  Object.freeze(["VIS-05, VIS-08, VIS-12", "Implemented", "TASK-112, TASK-127"]),
  Object.freeze(["VIS-07", "Implemented", "TASK-098, TASK-111, TASK-128"]),
  Object.freeze(["VIS-13", "Implemented", "TASK-121"]),
  Object.freeze(["VIS-14", "Implemented", "TASK-070-TASK-072, TASK-128"]),
  Object.freeze([
    "LC-01, LC-02, LC-04, LC-05, LC-06",
    "Implemented",
    "TASK-084, TASK-085, TASK-090, TASK-091, TASK-095",
  ]),
  Object.freeze(["LC-03, LC-08", "Implemented", "TASK-131, TASK-132"]),
  Object.freeze(["LC-07", "Implemented", "TASK-085, TASK-105"]),
  Object.freeze(["LC-09/10", "Implemented", "TASK-125, TASK-126"]),
  Object.freeze(["LC-11", "Implemented", "TASK-131, TASK-145, TASK-149"]),
  Object.freeze(["A-01, A-11", "Implemented", "TASK-098, TASK-111, TASK-128, TASK-145"]),
  Object.freeze(["A-02/A-03, A-04", "Implemented", "TASK-036, TASK-057, TASK-097-TASK-100"]),
  Object.freeze(["A-06, A-18/A-19/A-20", "Implemented", "TASK-100, TASK-103, TASK-105"]),
  Object.freeze(["A-07", "Implemented", "TASK-113, TASK-123"]),
  Object.freeze(["A-08/A-17, A-09", "Implemented", "TASK-110, TASK-123, TASK-127"]),
  Object.freeze(["A-10", "Implemented", "TASK-131, TASK-132"]),
  Object.freeze(["A-13", "Implemented", "TASK-003, TASK-145, TASK-147"]),
  Object.freeze(["A-14/A-15/A-16", "Implemented", "TASK-099, TASK-111, TASK-112"]),
  Object.freeze(["A-21/22/23/24", "Implemented", "TASK-036, TASK-045, TASK-098, TASK-147"]),
  Object.freeze(["CAT-P1-001", "Implemented", "TASK-109"]),
  Object.freeze(["CAT-P1-002", "Implemented", "TASK-112"]),
  Object.freeze(["CAT-P1-003", "Implemented", "TASK-123, TASK-127"]),
  Object.freeze(["CAT-P1-004", "Implemented", "TASK-125, TASK-126"]),
  Object.freeze(["CAT-P1-005", "Implemented", "TASK-123"]),
  Object.freeze(["CAT-P1-006", "Implemented", "TASK-128"]),
  Object.freeze(["CAT-P2-001/002/004/005", "Implemented", "TASK-120-TASK-124, TASK-127-TASK-130"]),
  Object.freeze([
    "F-01, F-03/F-04, F-09/F-10/F-12",
    "Rejected with evidence",
    "TASK-114, TASK-164",
  ]),
  Object.freeze(["F-02/F-08", "Implemented", "TASK-084, TASK-085, TASK-091, TASK-105"]),
  Object.freeze(["F-05", "Implemented", "TASK-100, TASK-103, TASK-113"]),
  Object.freeze(["F-06/F-07", "Implemented", "TASK-145-TASK-152"]),
  Object.freeze(["DGF-002", "Implemented", "TASK-009, TASK-110, TASK-119"]),
  Object.freeze(["DGF-003/DGF-004", "Implemented", "TASK-004, TASK-111, TASK-112, TASK-138"]),
  Object.freeze(["DGF-005", "Implemented", "TASK-022, TASK-083, TASK-144, TASK-167"]),
  Object.freeze(["DGF-006", "Implemented", "TASK-006, TASK-070-TASK-075, TASK-138"]),
  Object.freeze(["DGF-007/DGF-008", "Implemented", "TASK-022, TASK-083, TASK-149, TASK-167"]),
  Object.freeze([
    "DGF-009/010/011/012",
    "Implemented",
    "TASK-095, TASK-110, TASK-120, TASK-122, TASK-140",
  ]),
  Object.freeze(["React, Vue, Solid adapter strategy", "Removed", "TASK-114-TASK-118"]),
]);

function isSectionHeading(line) {
  return SECTION_HEADING_PATTERN.test(line);
}

function taskIdError(id, line) {
  return new Error(`plan task id is invalid at line ${String(line)}: ${id}`);
}

function parseDependencies(raw, taskId, line) {
  const value = raw.trim();
  if (value === "" || value === "None") return [];
  const parts = value.split(",").map((part) => part.trim().replace(/^`|`$/gu, ""));
  if (parts.some((part) => !TASK_ID_PATTERN.test(part))) {
    throw new Error(`plan task ${taskId} has invalid dependencies at line ${String(line)}`);
  }
  if (new Set(parts).size !== parts.length) {
    throw new Error(`plan task ${taskId} has duplicate dependencies`);
  }
  return parts;
}

function parseTask(records, heading, nextHeading, seen, releaseMode) {
  const { id } = heading;
  const line = heading.lineNumber;
  if (!TASK_ID_PATTERN.test(id)) throw taskIdError(id, line);
  if (seen.has(id)) throw new Error(`plan task ${id} is duplicated`);
  seen.add(id);
  const statusMatches = [];
  const dependencyMatches = [];
  const ownerMatches = [];
  const startRecord = heading.recordIndex + 1;
  const endRecord = nextHeading?.recordIndex ?? records.length;
  for (let recordIndex = startRecord; recordIndex < endRecord; recordIndex += 1) {
    const record = records[recordIndex];
    if (record.rootBlock && isSectionHeading(record.visibleLine)) break;
    if (!record.rootListItem || record.indent !== heading.indent) continue;
    const field = record.visibleLine.match(TASK_FIELD_PATTERN);
    if (field !== null) {
      const match = Object.freeze({
        index: record.index,
        line: record.lineNumber,
        value: field[2],
      });
      if (field[1] === "Status") statusMatches.push(match);
      else if (field[1] === "Depends on") dependencyMatches.push(match);
      else ownerMatches.push(match);
    }
  }
  if (statusMatches.length === 0) throw new Error(`plan task ${id} has no status`);
  if (statusMatches.length > 1) throw new Error(`plan task ${id} has duplicate statuses`);
  const status = statusMatches[0].value.trim();
  if (!VALID_STATUS_SET.has(status)) {
    throw new Error(`plan task ${id} has invalid status: ${status || "<empty>"}`);
  }
  if (dependencyMatches.length === 0) {
    throw new Error(`plan task ${id} has no dependency declaration`);
  }
  if (dependencyMatches.length > 1) {
    throw new Error(`plan task ${id} has duplicate dependency declarations`);
  }
  const dependencies = parseDependencies(dependencyMatches[0].value, id, dependencyMatches[0].line);
  if (releaseMode) {
    if (ownerMatches.length === 0) throw new Error(`plan task ${id} has no owner`);
    if (ownerMatches.length > 1) throw new Error(`plan task ${id} has duplicate owners`);
    if (normalizeMarkdownInline(ownerMatches[0].value).length === 0) {
      throw new Error(`plan task ${id} has no owner`);
    }
  }
  return Object.freeze({
    id,
    line,
    status,
    dependencies: Object.freeze(dependencies),
  });
}

export function parsePlan(source, { canonicalTaskIds = [], releaseMode = false } = {}) {
  if (typeof source !== "string") throw new TypeError("plan source must be text");
  const records = markdownLineRecords(source, { releaseMode });
  assertStructuralCensus(records, canonicalTaskIds, { releaseMode });
  const headings = [];
  for (const [recordIndex, record] of records.entries()) {
    if (record.code) continue;
    const heading = record.visibleLine.match(TASK_HEADING_PATTERN);
    if (heading !== null) {
      if (!record.rootBlock) {
        throw new Error(
          `plan task heading is not at document root at line ${String(record.lineNumber)}`,
        );
      }
      if (headings.length >= MAX_PLAN_TASKS) {
        throw new Error(`plan task count exceeds maximum of ${String(MAX_PLAN_TASKS)}`);
      }
      headings.push({
        id: heading[1],
        indent: record.indent,
        index: record.index,
        length: record.line.length,
        lineNumber: record.lineNumber,
        recordIndex,
      });
    }
    const nestedHeading = !record.rootBlock
      ? record.content.match(/^ {0,3}### \[(TASK-[^\]\r\n]+)\][^\r\n]*$/u)
      : null;
    if (nestedHeading !== null) {
      throw new Error(
        `plan task heading is not at document root at line ${String(record.lineNumber)}`,
      );
    }
    if (
      (!record.rootListItem && TASK_FIELD_PATTERN.test(record.visibleLine)) ||
      (!record.rootBlock && !record.rootListItem && TASK_FIELD_CONTENT_PATTERN.test(record.content))
    ) {
      throw new Error(
        `plan task field is not at document root at line ${String(record.lineNumber)}`,
      );
    }
  }
  if (headings.length === 0) {
    throw new Error(
      "plan has no task headings; structural census found no document-root declarations",
    );
  }
  const seen = new Set();
  const tasks = headings.map((heading, headingIndex) =>
    parseTask(records, heading, headings[headingIndex + 1], seen, releaseMode),
  );
  return Object.freeze(tasks);
}

function assertDependencies(tasks, requiredTaskIds) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) {
    for (const dependencyId of task.dependencies) {
      const dependency = byId.get(dependencyId);
      if (dependency === undefined) {
        throw new Error(`plan task ${task.id} depends on missing task ${dependencyId}`);
      }
      if (task.status === "Complete" && dependency.status !== "Complete") {
        throw new Error(
          `plan task ${task.id} is Complete but dependency ${dependency.id} is ${dependency.status}`,
        );
      }
    }
  }
  const visited = new Set();
  for (const task of tasks) {
    visitDependencies(task.id, byId, new Set(), visited, []);
  }
  for (const taskId of requiredTaskIds) {
    if (!byId.has(taskId)) throw new Error(`plan task ${taskId} is missing`);
  }
  return byId;
}

function visitDependencies(taskId, byId, visiting, visited, path) {
  if (visited.has(taskId)) return;
  if (visiting.has(taskId)) {
    const cycleStart = path.indexOf(taskId);
    const cycle = [...path.slice(cycleStart), taskId];
    throw new Error(`plan dependency cycle: ${cycle.join(" -> ")}`);
  }
  const task = byId.get(taskId);
  if (task === undefined) return;
  visiting.add(taskId);
  path.push(taskId);
  for (const dependencyId of task.dependencies) {
    visitDependencies(dependencyId, byId, visiting, visited, path);
  }
  path.pop();
  visiting.delete(taskId);
  visited.add(taskId);
}

function dispositionCells(line) {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return [];
  return trimmed
    .replace(/^\||\|$/gu, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isTableSeparator(cells) {
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/u.test(cell));
}

function assertFindingDisposition(finding, disposition) {
  const name = normalizeMarkdownInline(finding);
  const value = normalizeMarkdownInline(disposition);
  if (!TERMINAL_DISPOSITION_SET.has(value)) {
    throw new Error(
      `plan finding ${name || "<unnamed>"} has unresolved disposition: ${value || "<empty>"}`,
    );
  }
}

function assertDispositionTables(source) {
  const records = markdownLineRecords(source);
  for (let index = 0; index < records.length; index += 1) {
    const header = dispositionCells(records[index].maskedLine);
    if (header.length === 0) continue;
    if (!records[index].rootBlock) continue;
    const findingIndex = header.findIndex(isFindingEvidenceHeaderCell);
    const dispositionIndex = header.findIndex(isDispositionHeaderCell);
    if (findingIndex < 0 || dispositionIndex < 0) continue;
    const separator = dispositionCells(records[index + 1]?.maskedLine ?? "");
    if (!isTableSeparator(separator)) continue;
    const headerIndex = index;
    for (index += 2; index < records.length; index += 1) {
      if (index - headerIndex - 1 > MAX_TABLE_ROWS) {
        throw new Error(
          `plan finding table exceeds maximum length of ${String(MAX_TABLE_ROWS)} rows`,
        );
      }
      const cells = dispositionCells(records[index].maskedLine);
      if (cells.length === 0) {
        index -= 1;
        break;
      }
      if (isTableSeparator(cells)) continue;
      if (findingIndex >= cells.length || dispositionIndex >= cells.length) {
        throw new Error(`plan finding table row is malformed at line ${String(index + 1)}`);
      }
      assertFindingDisposition(cells[findingIndex], cells[dispositionIndex]);
    }
  }
}

function strictTableCells(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return undefined;
  return trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function isDispositionHeaderCell(cell) {
  return /^(?:(?:final|finding) )?(?:disposition|resolution|status|result|outcome)$/iu.test(
    normalizeMarkdownInline(cell),
  );
}

function isFindingHeaderCell(cell) {
  return /^(?:accepted )?findings?(?:\s+ids?)?$|^issues?$|^id$/iu.test(
    normalizeMarkdownInline(cell),
  );
}

function isFindingEvidenceHeaderCell(cell) {
  return /^(?:accepted )?findings?(?:\s+ids?)?$|^issues?$/iu.test(normalizeMarkdownInline(cell));
}

function looksLikeFindingIdentifier(value) {
  return isFindingSpecificIdentifier(value);
}

function looksLikeFindingRow(cells) {
  return cells.some(looksLikeFindingIdentifier);
}

function findingTableCells(line) {
  const strict = strictTableCells(line);
  return strict ?? dispositionCells(line);
}

function hasFindingRowAfterHeader(records, headerIndex) {
  const separator = strictTableCells(records[headerIndex + 1]?.maskedLine ?? "");
  if (separator === undefined || !isTableSeparator(separator)) return false;
  for (let index = headerIndex + 2; index < records.length; index += 1) {
    if (index - headerIndex - 1 > MAX_TABLE_ROWS) {
      throw new Error(
        `plan finding table exceeds maximum length of ${String(MAX_TABLE_ROWS)} rows`,
      );
    }
    const line = records[index].maskedLine.trim();
    if (line.length === 0) return false;
    const cells = strictTableCells(records[index].maskedLine);
    if (cells === undefined) return false;
    if (looksLikeFindingRow(cells)) return true;
  }
  return false;
}

function assertCanonicalDispositionTable(source) {
  const records = markdownLineRecords(source);
  const candidates = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    const cells = strictTableCells(record.maskedLine);
    if (
      cells !== undefined &&
      record.rootBlock &&
      cells.some(isFindingHeaderCell) &&
      cells.some(isDispositionHeaderCell) &&
      (cells.some(isFindingEvidenceHeaderCell) || hasFindingRowAfterHeader(records, index))
    ) {
      candidates.push(index);
    }
  }
  if (candidates.length === 0) {
    throw new Error("plan canonical finding disposition table is missing");
  }
  if (candidates.length > 1) {
    throw new Error("plan canonical finding disposition table is duplicated");
  }
  const headerIndex = candidates[0];
  const header = strictTableCells(records[headerIndex].maskedLine);
  if (
    JSON.stringify(header) !== JSON.stringify(["Findings", "Final disposition", "Owning tasks"])
  ) {
    throw new Error("plan canonical finding disposition table header is invalid");
  }
  const separator = strictTableCells(records[headerIndex + 1]?.maskedLine ?? "");
  if (separator === undefined || separator.length !== 3 || !isTableSeparator(separator)) {
    throw new Error("plan canonical finding disposition table separator is invalid");
  }
  const rows = [];
  let tableEnd = headerIndex + 2;
  for (let index = headerIndex + 2; index < records.length; index += 1) {
    if (index - headerIndex - 1 > MAX_TABLE_ROWS) {
      throw new Error(
        `plan finding table exceeds maximum length of ${String(MAX_TABLE_ROWS)} rows`,
      );
    }
    const record = records[index];
    const trimmed = record.maskedLine.trim();
    if (trimmed.length === 0) {
      tableEnd = index;
      break;
    }
    const cells = strictTableCells(record.maskedLine);
    if (cells === undefined) {
      if (trimmed.includes("|")) {
        throw new Error(`plan finding table row is malformed at line ${String(index + 1)}`);
      }
      tableEnd = index;
      break;
    }
    if (!record.rootBlock) {
      throw new Error(
        `plan finding table row is not at document root at line ${String(index + 1)}`,
      );
    }
    if (cells.length !== 3) {
      throw new Error(`plan finding table row is malformed at line ${String(index + 1)}`);
    }
    if (cells[0].length === 0) {
      throw new Error(`plan finding table row has a blank finding at line ${String(index + 1)}`);
    }
    assertFindingDisposition(cells[0], cells[1]);
    rows.push(cells);
    tableEnd = index + 1;
  }
  const seen = new Set();
  for (const row of rows) {
    const key = row.join("\u0000");
    if (seen.has(key)) {
      throw new Error(`plan finding table row is duplicated: ${row[0]}`);
    }
    seen.add(key);
  }
  if (rows.length !== CANONICAL_FINDING_ROWS.length) {
    throw new Error(
      `plan canonical finding disposition table has ${String(rows.length)} rows; expected ${String(CANONICAL_FINDING_ROWS.length)}`,
    );
  }
  for (let index = 0; index < CANONICAL_FINDING_ROWS.length; index += 1) {
    if (JSON.stringify(rows[index]) !== JSON.stringify(CANONICAL_FINDING_ROWS[index])) {
      throw new Error(`plan canonical finding disposition row ${String(index + 1)} is invalid`);
    }
  }
  return Object.freeze({ end: tableEnd, start: headerIndex });
}

const FINDING_START_PATTERN =
  /^ {0,3}(?:[-*][ \t]+)?\*{0,2}(?:ID|Finding|Accepted finding)\s*:\s*\*{0,2}\s*(.*?)\s*$/iu;
const FINDING_FIELD_PATTERN =
  /^ {0,3}(?:[-*][ \t]+)?\*{0,2}(?:Final disposition|Disposition|Resolution|Finding status|Status)\s*:\s*\*{0,2}\s*(.*?)\s*$/iu;
const FINDING_START_CONTENT_PATTERN =
  /^ {0,3}\*{0,2}(?:ID|Finding|Accepted finding)\s*:\s*\*{0,2}\s*(.*?)\s*$/iu;
const FINDING_FIELD_CONTENT_PATTERN =
  /^ {0,3}\*{0,2}(?:Final disposition|Disposition|Resolution|Finding status|Status)\s*:\s*\*{0,2}\s*(.*?)\s*$/iu;
const REVIEWER_OWNERSHIP_CONTENT_PATTERN =
  /^ {0,3}\*{0,2}(?:Owner|Owning tasks?|Task owner|Owned by)\s*:\s*\*{0,2}\s*(.*?)\s*$/iu;

function isReviewerBlockLine(record) {
  return (
    !record.code &&
    record.unsupportedText.length === 0 &&
    record.maskedLine.trim() !== "" &&
    !/^ {0,3}#{1,6}(?:[ \t]+|$)/u.test(record.maskedLine)
  );
}

function isReviewerSeverityRecord(record) {
  return (
    reviewerSeverityFromLine(record.maskedLine) !== undefined ||
    reviewerSeverityFromLine(record.content) !== undefined ||
    reviewerSeverityFromLine(record.line) !== undefined
  );
}

function reviewerSeverityFromRecord(record) {
  return (
    reviewerSeverityFromLine(record.maskedLine) ??
    reviewerSeverityFromLine(record.content) ??
    reviewerSeverityFromLine(record.line)
  );
}

function reviewerBlockBounds(records, start) {
  let first = start;
  while (
    first > 0 &&
    isReviewerBlockLine(records[first - 1]) &&
    !isReviewerSeverityRecord(records[first - 1])
  ) {
    first -= 1;
  }
  let last = start;
  while (
    last + 1 < records.length &&
    isReviewerBlockLine(records[last + 1]) &&
    !isReviewerSeverityRecord(records[last + 1])
  ) {
    last += 1;
  }
  if (last - first + 1 > MAX_REVIEWER_BLOCK_LINES) {
    throw new Error(
      `plan reviewer finding block exceeds maximum length of ${String(MAX_REVIEWER_BLOCK_LINES)} lines`,
    );
  }
  return Object.freeze({ first, last });
}

function findingIdentifierFromRecord(record) {
  if (!record.rootBlock && !record.rootListItem) return undefined;
  const findingMatch = findingStartMatch(record);
  if (findingMatch === null) return undefined;
  return normalizeMarkdownInline(findingMatch[1]);
}

function normalizedVisibleLine(record) {
  if (record.code || record.unsupportedText.length > 0) return undefined;
  return normalizeMarkdownInline(record.visibleLine);
}

function findingStartMatch(record) {
  const direct =
    record.maskedLine.match(FINDING_START_PATTERN) ??
    record.content.match(FINDING_START_CONTENT_PATTERN);
  if (direct !== null) return direct;
  const normalized = normalizedVisibleLine(record);
  return (
    normalized?.match(FINDING_START_PATTERN) ??
    normalized?.match(FINDING_START_CONTENT_PATTERN) ??
    null
  );
}

function findingFieldMatch(record) {
  const direct =
    record.maskedLine.match(FINDING_FIELD_PATTERN) ??
    record.content.match(FINDING_FIELD_CONTENT_PATTERN);
  if (direct !== null) return direct;
  const normalized = normalizedVisibleLine(record);
  return (
    normalized?.match(FINDING_FIELD_PATTERN) ??
    normalized?.match(FINDING_FIELD_CONTENT_PATTERN) ??
    null
  );
}

function findingFieldValue(record) {
  return findingFieldMatch(record)?.[1]?.trim();
}

function reviewerOwnershipValue(record) {
  const direct =
    record.maskedLine.match(REVIEWER_OWNERSHIP_PATTERN)?.[1]?.trim() ??
    record.content.match(REVIEWER_OWNERSHIP_CONTENT_PATTERN)?.[1]?.trim();
  if (direct !== undefined) return direct;
  const normalized = normalizedVisibleLine(record);
  return (
    normalized?.match(REVIEWER_OWNERSHIP_PATTERN)?.[1]?.trim() ??
    normalized?.match(REVIEWER_OWNERSHIP_CONTENT_PATTERN)?.[1]?.trim()
  );
}

function reviewerRecordValues(records, start) {
  const bounds = reviewerBlockBounds(records, start);
  let identifier;
  let disposition;
  let owner;
  for (let next = bounds.first; next <= bounds.last; next += 1) {
    const nextRecord = records[next];
    const candidateIdentifier = findingIdentifierFromRecord(nextRecord);
    if (candidateIdentifier !== undefined && identifier === undefined) {
      identifier = candidateIdentifier;
    }
    const dispositionField = findingFieldValue(nextRecord);
    if (dispositionField !== undefined && disposition === undefined) {
      disposition = dispositionField;
    }
    const ownerField = reviewerOwnershipValue(nextRecord);
    if (ownerField !== undefined && owner === undefined) owner = ownerField;
  }
  return { disposition, identifier, owner };
}

function assertFindingBlocks(source) {
  const records = markdownLineRecords(source);
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.code) continue;
    const reviewerSeverity = reviewerSeverityFromRecord(record);
    const findingMatch = findingStartMatch(record);
    if (findingMatch === null && reviewerSeverity === undefined) continue;
    if (!record.rootBlock && !record.rootListItem) {
      throw new Error(
        `plan finding declaration is not at document root at line ${String(record.lineNumber)}`,
      );
    }
    if (reviewerSeverity !== undefined) {
      const { disposition, identifier, owner } = reviewerRecordValues(records, index);
      if (identifier === undefined || identifier.length === 0) {
        throw new Error(`plan reviewer finding ${reviewerSeverity} has no identifier`);
      }
      assertFindingDisposition(identifier, disposition ?? "");
      if (normalizeMarkdownInline(owner ?? "").length === 0) {
        throw new Error(`plan reviewer finding ${identifier} has no owning task`);
      }
      continue;
    }
    const finding = normalizeMarkdownInline(findingMatch[1]);
    if (finding.length === 0) {
      throw new Error("plan finding <unnamed> has unresolved disposition: <empty>");
    }
    let disposition;
    for (let next = index + 1; next < records.length; next += 1) {
      const nextRecord = records[next];
      const line = nextRecord.maskedLine;
      if (line.trim() === "" || /^#{1,3}\s/u.test(line)) break;
      if (next - index >= MAX_REVIEWER_BLOCK_LINES) {
        throw new Error(
          `plan finding block exceeds maximum length of ${String(MAX_REVIEWER_BLOCK_LINES)} lines`,
        );
      }
      const field = findingFieldValue(nextRecord);
      if (field !== undefined) {
        if (!nextRecord.rootBlock && !nextRecord.rootListItem) {
          throw new Error(
            `plan finding declaration is not at document root at line ${String(nextRecord.lineNumber)}`,
          );
        }
        disposition = field;
        break;
      }
    }
    assertFindingDisposition(finding, disposition ?? "");
  }
}

function assertNoNestedFindingDeclarations(source) {
  const records = markdownLineRecords(source);
  for (const record of records) {
    if (record.code || record.rootBlock || record.rootListItem) continue;
    const finding = findingStartMatch(record);
    const field = findingFieldMatch(record);
    const reviewerSeverity = reviewerSeverityFromRecord(record);
    const cells = findingTableCells(record.maskedLine);
    if (
      finding !== null ||
      field !== null ||
      reviewerSeverity !== undefined ||
      (cells.length > 0 &&
        ((cells.some(isFindingEvidenceHeaderCell) && cells.some(isDispositionHeaderCell)) ||
          looksLikeFindingRow(cells)))
    ) {
      throw new Error(
        `plan finding declaration is not at document root at line ${String(record.lineNumber)}`,
      );
    }
  }
}

function assertNoFindingBlocks(source, canonicalTable) {
  const records = markdownLineRecords(source);
  let activeTask = false;
  for (let index = 0; index < records.length; index += 1) {
    if (index >= canonicalTable.start && index < canonicalTable.end) continue;
    const record = records[index];
    if (record.code) continue;
    const line = record.maskedLine;
    if (record.rootBlock && TASK_HEADING_PATTERN.test(line)) activeTask = true;
    else if (record.rootBlock && isSectionHeading(line)) activeTask = false;
    const finding = findingStartMatch(record)?.[1]?.trim();
    const reviewerSeverity = reviewerSeverityFromRecord(record);
    if (reviewerSeverity !== undefined) {
      throw new Error(
        `plan reviewer finding block is not allowed in the canonical table: ${reviewerSeverity}`,
      );
    }
    if (finding !== undefined) {
      throw new Error(`plan finding block is not allowed in the canonical table: ${finding}`);
    }
    const field = findingFieldMatch(record);
    if (field !== null) {
      const label = line.match(
        /(?:Final disposition|Disposition|Resolution|Finding status|Status)/iu,
      )?.[0];
      if (
        label === "Status" &&
        activeTask &&
        record.rootListItem &&
        TASK_FIELD_PATTERN.test(line)
      ) {
        continue;
      }
      throw new Error(`plan finding field is not allowed outside the canonical table: ${label}`);
    }
    const tableCells = findingTableCells(line);
    if (
      (tableCells.some(isFindingEvidenceHeaderCell) && tableCells.some(isDispositionHeaderCell)) ||
      looksLikeFindingRow(tableCells)
    ) {
      throw new Error(
        `plan finding table contains an extra declaration at line ${String(index + 1)}`,
      );
    }
  }
}

function assertTaskInventory(tasks) {
  const actualIds = tasks.map(({ id }) => id);
  const actualSet = new Set(actualIds);
  const canonicalSet = new Set(CANONICAL_TASK_IDS);
  const missing = CANONICAL_TASK_IDS.find((id) => !actualSet.has(id));
  if (missing !== undefined) throw new Error(`plan task ${missing} is missing`);
  const extra = actualIds.find((id) => !canonicalSet.has(id));
  if (extra !== undefined) throw new Error(`plan task ${extra} is not in the canonical inventory`);
  if (actualIds.length !== CANONICAL_TASK_IDS.length) {
    throw new Error("plan task inventory has an unexpected number of tasks");
  }
  for (let index = 0; index < CANONICAL_TASK_IDS.length; index += 1) {
    if (actualIds[index] !== CANONICAL_TASK_IDS[index]) {
      throw new Error(
        `plan task inventory order differs at position ${String(index + 1)}: expected ${CANONICAL_TASK_IDS[index]}, found ${actualIds[index]}`,
      );
    }
  }
}

function assertReleaseCompletion(tasks) {
  for (const task of tasks) {
    if (task.status !== "Complete") {
      throw new Error(`plan release task ${task.id} must be Complete (found ${task.status})`);
    }
  }
}

function assertFinalClosure(tasks, finalTaskId) {
  const finalTask = tasks.find((task) => task.id === finalTaskId);
  if (finalTask?.status !== "Complete") return;
  const finalNumber = Number(finalTaskId.match(/^TASK-(\d{3})/u)?.[1]);
  for (const task of tasks) {
    const taskNumber = Number(task.id.match(/^TASK-(\d{3})/u)?.[1]);
    if (task.id === finalTaskId || task.status === "Complete") continue;
    if (Number.isFinite(taskNumber) && taskNumber < finalNumber) {
      throw new Error(`plan ${finalTaskId} is Complete before ${task.id} is Complete`);
    }
    throw new Error(`plan ${finalTaskId} is Complete while ${task.id} is ${task.status}`);
  }
}

function assertPlanMode(mode) {
  if (mode !== "progress" && mode !== "release") {
    throw new Error(`plan validation mode is invalid: ${String(mode)}`);
  }
}

export function validatePlan(
  source,
  { mode = "progress", requiredTaskIds = [], finalTaskId = "TASK-169" } = {},
) {
  assertPlanMode(mode);
  const tasks = parsePlan(source, {
    canonicalTaskIds: mode === "release" ? CANONICAL_TASK_IDS : [],
    releaseMode: mode === "release",
  });
  if (mode === "release") {
    assertTaskInventory(tasks);
    assertReleaseCompletion(tasks);
    assertDependencies(tasks, CANONICAL_TASK_IDS);
    const canonicalTable = assertCanonicalDispositionTable(source);
    assertNoFindingBlocks(source, canonicalTable);
  } else {
    assertDependencies(tasks, requiredTaskIds);
    assertDispositionTables(source);
    assertFindingBlocks(source);
    assertNoNestedFindingDeclarations(source);
    assertFinalClosure(tasks, finalTaskId);
  }
  return Object.freeze({ tasks, taskIds: Object.freeze(tasks.map(({ id }) => id)) });
}

function planIdentity(stats) {
  const fields = ["birthtimeNs", "ctimeNs", "dev", "ino", "mode", "mtimeNs", "size"];
  if (fields.some((field) => typeof stats[field] !== "bigint")) {
    throw new Error("plan file identity evidence is unavailable");
  }
  return Object.freeze({
    birthtimeNs: stats.birthtimeNs,
    ctimeNs: stats.ctimeNs,
    dev: stats.dev,
    ino: stats.ino,
    mode: stats.mode,
    mtimeNs: stats.mtimeNs,
    size: stats.size,
  });
}

function samePlanIdentity(left, right) {
  return (
    left !== null &&
    right !== null &&
    typeof left === "object" &&
    typeof right === "object" &&
    ["birthtimeNs", "ctimeNs", "dev", "ino", "mode", "mtimeNs", "size"].every(
      (field) => typeof left[field] === "bigint" && left[field] === right[field],
    )
  );
}

function assertPlanFileSize(size) {
  if (size > BigInt(MAX_PLAN_FILE_BYTES)) {
    throw new Error(
      `plan file exceeds maximum size of ${String(MAX_PLAN_FILE_BYTES)} bytes: ${PLAN_FILE}`,
    );
  }
}

function planFileBytes(planPath) {
  let pathStats;
  try {
    pathStats = lstatSync(planPath, { bigint: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error(`plan file is missing: ${PLAN_FILE}`, { cause: error });
    }
    throw new Error(`plan file cannot be inspected: ${PLAN_FILE}`, { cause: error });
  }
  if (!pathStats.isFile() || pathStats.isSymbolicLink()) {
    throw new Error(`plan file is not a regular file: ${PLAN_FILE}`);
  }
  assertPlanFileSize(pathStats.size);
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  let descriptor;
  try {
    descriptor = openSync(planPath, constants.O_RDONLY | noFollow);
  } catch (error) {
    throw new Error(`plan file cannot be opened without following symlinks: ${PLAN_FILE}`, {
      cause: error,
    });
  }
  try {
    const originalIdentity = planIdentity(pathStats);
    const beforeRead = fstatSync(descriptor, { bigint: true });
    if (!beforeRead.isFile() || beforeRead.isSymbolicLink()) {
      throw new Error(`plan file is not a regular file: ${PLAN_FILE}`);
    }
    const beforeIdentity = planIdentity(beforeRead);
    if (!samePlanIdentity(originalIdentity, beforeIdentity)) {
      throw new Error(`plan file changed while it was being opened: ${PLAN_FILE}`);
    }
    const buffer = Buffer.alloc(MAX_PLAN_FILE_BYTES + 1);
    let byteLength = 0;
    while (byteLength < buffer.byteLength) {
      const read = readSync(descriptor, buffer, byteLength, buffer.byteLength - byteLength, null);
      if (read === 0) break;
      byteLength += read;
    }
    if (byteLength > MAX_PLAN_FILE_BYTES) {
      throw new Error(
        `plan file exceeds maximum size of ${String(MAX_PLAN_FILE_BYTES)} bytes: ${PLAN_FILE}`,
      );
    }
    const bytes = buffer.subarray(0, byteLength);
    const afterRead = fstatSync(descriptor, { bigint: true });
    const afterIdentity = planIdentity(afterRead);
    if (
      !afterRead.isFile() ||
      afterRead.isSymbolicLink() ||
      !samePlanIdentity(originalIdentity, afterIdentity) ||
      !samePlanIdentity(beforeIdentity, afterIdentity) ||
      afterIdentity.size !== BigInt(bytes.byteLength)
    ) {
      throw new Error(`plan file changed while it was being read: ${PLAN_FILE}`);
    }
    assertPlanFileSize(afterIdentity.size);
    return Object.freeze({ bytes, identity: afterIdentity });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("plan file ")) throw error;
    throw new Error(`plan file cannot be read: ${PLAN_FILE}`, { cause: error });
  } finally {
    closeSync(descriptor);
  }
}

export function assertPlan(root = ROOT, options = {}) {
  const planPath = join(resolve(root), PLAN_FILE);
  const { bytes, identity } = planFileBytes(planPath);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const { mode = "progress", requiredTaskIds = [], finalTaskId = "TASK-169" } = options;
  const result = validatePlan(bytes.toString("utf8"), {
    mode,
    requiredTaskIds,
    finalTaskId,
  });
  if (
    options.expected !== undefined &&
    (options.expected.digest !== digest ||
      options.expected.identity === undefined ||
      !samePlanIdentity(identity, options.expected.identity))
  ) {
    throw new Error("plan file changed while the release gate was running");
  }
  return Object.freeze({ ...result, digest, identity, path: planPath });
}

export {
  CANONICAL_FINDING_ROWS,
  CANONICAL_TASK_IDS,
  MAX_INLINE_NESTING,
  MAX_PLAN_FILE_BYTES,
  MAX_PLAN_LINE_LENGTH,
  MAX_PLAN_LINES,
  MAX_PLAN_TASKS,
  RELEASE_TASK_IDS,
  TERMINAL_DISPOSITIONS,
  VALID_STATUSES,
};

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    const argumentsList = process.argv.slice(2);
    if (argumentsList.includes("--help") || argumentsList.includes("-h")) {
      if (
        argumentsList.length !== 1 ||
        (argumentsList[0] !== "--help" && argumentsList[0] !== "-h")
      ) {
        throw new Error("usage: plan-validator accepts one mode or repository root");
      }
      process.stdout.write(
        "Usage: npm run plan:check [-- <repository-root>]\n" +
          "       npm run plan:check -- --progress [<repository-root>]\n" +
          "       npm run plan:check -- --release [<repository-root>]\n",
      );
    } else {
      const modeArguments = argumentsList.filter(
        (argument) => argument === "--release" || argument === "--progress",
      );
      if (modeArguments.length > 1) {
        throw new Error("usage: plan-validator accepts one validation mode");
      }
      const mode = modeArguments[0] === "--release" ? "release" : "progress";
      const positional = argumentsList.filter((argument) => !modeArguments.includes(argument));
      if (positional.length > 1) {
        throw new Error("usage: plan-validator accepts at most one repository root");
      }
      const root = positional[0] === undefined ? ROOT : resolve(positional[0]);
      const result = assertPlan(root, { mode });
      process.stdout.write(
        `plan: valid (${String(result.tasks.length)} tasks, sha256 ${result.digest})\n`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`plan: ${message}\n`);
    process.exitCode = 1;
  }
}
