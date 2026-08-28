#!/usr/bin/env node

import { lstatSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLAN_FILE = "PLAN.md";
const TASK_ID_PATTERN = /^TASK-\d{3}[A-Z]*$/u;
const TASK_HEADING_PATTERN = /^### \[(TASK-[^\]\r\n]+)\][^\r\n]*$/u;
const FENCE_PATTERN = /^\s*(`{3,}|~{3,})/u;
const STATUS_PATTERN = /^[ \t]*[-*][ \t]+\*\*Status:\*\*[ \t]*([^\r\n]*)$/gmu;
const DEPENDS_PATTERN = /^[ \t]*[-*][ \t]+\*\*Depends on:\*\*[ \t]*([^\r\n]*)$/gmu;
const VALID_STATUSES = Object.freeze(["Pending", "In Progress", "Blocked", "Complete"]);
const VALID_STATUS_SET = new Set(VALID_STATUSES);
const RELEASE_TASK_IDS = Object.freeze(
  Array.from({ length: 169 }, (_, index) => `TASK-${String(index + 1).padStart(3, "0")}`),
);
const FINAL_DISPOSITION_PATTERN =
  /^(?:implemented|removed|fixed|resolved|closed|complete|pass(?:ed)?|rejected\s+with\s+evidence|explicitly\s+unsupported|not\s+applicable)\b/iu;
const UNRESOLVED_DISPOSITION_PATTERN =
  /^(?:accepted|open|pending|blocked|unresolved|in\s+progress|outstanding|todo|not\s+(?:implemented|removed|fixed|resolved|closed|complete)|partially\s+(?:implemented|fixed|resolved|complete)|will\s+(?:be\s+)?(?:implemented|removed|fixed|resolved|closed|complete))\b/iu;

function lineNumber(source, offset) {
  return source.slice(0, offset).split("\n").length;
}

function taskSection(source, heading, nextHeading) {
  const start = heading.index + heading.length;
  const end = nextHeading?.index ?? source.length;
  return source.slice(start, end);
}

function maskLine(line) {
  return line.replace(/[^\r]/g, " ");
}

function maskFencedContent(source) {
  const maskedLines = [];
  let fenceCharacter;
  let fenceLength = 0;
  for (const rawLine of source.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const fence = line.match(FENCE_PATTERN)?.[1];
    if (fence !== undefined) {
      const character = fence[0];
      if (fenceCharacter === undefined) {
        fenceCharacter = character;
        fenceLength = fence.length;
      } else if (character === fenceCharacter && fence.length >= fenceLength) {
        fenceCharacter = undefined;
        fenceLength = 0;
      }
      maskedLines.push(maskLine(rawLine));
    } else {
      maskedLines.push(fenceCharacter === undefined ? rawLine : maskLine(rawLine));
    }
  }
  if (fenceCharacter !== undefined) throw new Error("plan contains an unclosed code fence");
  return maskedLines.join("\n");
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

function parseTask(source, heading, nextHeading, seen) {
  const { id, index } = heading;
  const line = lineNumber(source, index);
  if (!TASK_ID_PATTERN.test(id)) throw taskIdError(id, line);
  if (seen.has(id)) throw new Error(`plan task ${id} is duplicated`);
  seen.add(id);
  const section = taskSection(source, heading, nextHeading);
  const statusMatches = [...section.matchAll(STATUS_PATTERN)];
  if (statusMatches.length === 0) throw new Error(`plan task ${id} has no status`);
  if (statusMatches.length > 1) throw new Error(`plan task ${id} has duplicate statuses`);
  const status = statusMatches[0][1].trim();
  if (!VALID_STATUS_SET.has(status)) {
    throw new Error(`plan task ${id} has invalid status: ${status || "<empty>"}`);
  }
  const dependencyMatches = [...section.matchAll(DEPENDS_PATTERN)];
  if (dependencyMatches.length > 1) {
    throw new Error(`plan task ${id} has duplicate dependency declarations`);
  }
  const dependencies =
    dependencyMatches.length === 0
      ? []
      : parseDependencies(
          dependencyMatches[0][1],
          id,
          line + lineNumber(section, dependencyMatches[0].index) - 1,
        );
  return Object.freeze({
    id,
    line,
    status,
    dependencies: Object.freeze(dependencies),
  });
}

export function parsePlan(source) {
  if (typeof source !== "string") throw new TypeError("plan source must be text");
  const maskedSource = maskFencedContent(source);
  const headings = [];
  let index = 0;
  for (const rawLine of maskedSource.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const heading = line.match(TASK_HEADING_PATTERN);
    if (heading !== null) {
      headings.push({ id: heading[1], index, length: line.length });
    }
    index += rawLine.length + 1;
  }
  if (headings.length === 0) throw new Error("plan has no task headings");
  const seen = new Set();
  const tasks = headings.map((heading, headingIndex) =>
    parseTask(maskedSource, heading, headings[headingIndex + 1], seen),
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
  const nextPath = [...path, taskId];
  for (const dependencyId of task.dependencies) {
    visitDependencies(dependencyId, byId, visiting, visited, nextPath);
  }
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
  const value = disposition.trim();
  if (
    value.length === 0 ||
    !FINAL_DISPOSITION_PATTERN.test(value) ||
    UNRESOLVED_DISPOSITION_PATTERN.test(value)
  ) {
    throw new Error(
      `plan finding ${finding || "<unnamed>"} has unresolved disposition: ${value || "<empty>"}`,
    );
  }
}

function assertDispositionTables(source) {
  const lines = maskFencedContent(source).split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const header = dispositionCells(lines[index]);
    if (header.length === 0) continue;
    const findingIndex = header.findIndex((cell) => /^(?:finding|findings|id)$/iu.test(cell));
    const dispositionIndex = header.findIndex((cell) =>
      /(?:disposition|resolution|status)/iu.test(cell),
    );
    if (findingIndex < 0 || dispositionIndex < 0) continue;
    const separator = dispositionCells(lines[index + 1] ?? "");
    if (!isTableSeparator(separator)) continue;
    for (index += 2; index < lines.length; index += 1) {
      const cells = dispositionCells(lines[index]);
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

const FINDING_START_PATTERN =
  /^\s*(?:[-*]\s*)?\*{0,2}(?:ID|Finding|Accepted finding)\s*:\s*\*{0,2}\s*(.*?)\s*$/iu;
const FINDING_FIELD_PATTERN =
  /^\s*(?:[-*]\s*)?\*{0,2}(?:Final disposition|Disposition|Resolution|Finding status|Status)\s*:\s*\*{0,2}\s*(.*?)\s*$/iu;

function assertFindingBlocks(source) {
  const lines = maskFencedContent(source).split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const finding = lines[index].match(FINDING_START_PATTERN)?.[1]?.trim();
    if (finding === undefined || finding.length === 0) continue;
    let disposition;
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next];
      if (line.trim() === "" || /^#{1,3}\s/u.test(line)) break;
      const field = line.match(FINDING_FIELD_PATTERN)?.[1]?.trim();
      if (field !== undefined) {
        disposition = field;
        break;
      }
    }
    assertFindingDisposition(finding, disposition ?? "");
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

export function validatePlan(source, { requiredTaskIds = [], finalTaskId = "TASK-169" } = {}) {
  const tasks = parsePlan(source);
  assertDependencies(tasks, requiredTaskIds);
  assertDispositionTables(source);
  assertFindingBlocks(source);
  assertFinalClosure(tasks, finalTaskId);
  return Object.freeze({ tasks, taskIds: Object.freeze(tasks.map(({ id }) => id)) });
}

export function assertPlan(root = ROOT, options = {}) {
  const planPath = join(resolve(root), PLAN_FILE);
  let stats;
  try {
    stats = lstatSync(planPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error(`plan file is missing: ${PLAN_FILE}`, { cause: error });
    }
    throw new Error(`plan file cannot be inspected: ${PLAN_FILE}`, { cause: error });
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error(`plan file is not a regular file: ${PLAN_FILE}`);
  }
  let source;
  try {
    source = readFileSync(planPath, "utf8");
  } catch (error) {
    throw new Error(`plan file cannot be read: ${PLAN_FILE}`, { cause: error });
  }
  const requiredTaskIds = options.requiredTaskIds ?? RELEASE_TASK_IDS;
  const result = validatePlan(source, { ...options, requiredTaskIds });
  return Object.freeze({ ...result, path: planPath });
}

export { RELEASE_TASK_IDS, VALID_STATUSES };

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    const argumentsList = process.argv.slice(2);
    if (argumentsList.length > 1 || argumentsList[0] === "--help" || argumentsList[0] === "-h") {
      if (
        argumentsList.length === 1 &&
        (argumentsList[0] === "--help" || argumentsList[0] === "-h")
      ) {
        process.stdout.write("Usage: npm run plan:check [-- <repository-root>]\n");
      } else {
        throw new Error("usage: plan-validator accepts at most one repository root");
      }
    } else {
      const root = argumentsList[0] === undefined ? ROOT : resolve(argumentsList[0]);
      const result = assertPlan(root);
      process.stdout.write(`plan: valid (${String(result.tasks.length)} tasks)\n`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`plan: ${message}\n`);
    process.exitCode = 1;
  }
}
