import { createHash } from "node:crypto";

import { sha256CanonicalJson } from "@sytui/spec";

import type {
  PairedExpectedInput,
  PairedExpectedLayoutNode,
  PairedJsonValue,
  PairedScenario,
  PairedScenarioId,
} from "./types.ts";

const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const MAX_ID_LENGTH = 128;
const MAX_TEXT_LENGTH = 16_384;
const MAX_LAYOUT_NODES = 256;
const MAX_TEXT_NODES = 256;
const MAX_RENDER_LINES = 32_768;

export interface PairedSemanticWitness {
  readonly semanticHash: string;
  readonly quality: 1;
}

export type PairedObservationValidation =
  | Readonly<{ readonly ok: true; readonly value: PairedSemanticWitness }>
  | Readonly<{ readonly ok: false; readonly error: string }>;

export class PairedSemanticValidationError extends Error {
  readonly code = "SYTUI_PAIRED_SEMANTIC_INVALID" as const;

  constructor(message: string) {
    super(message);
    this.name = "PairedSemanticValidationError";
  }
}

type UnknownRecord = { readonly [key: string]: unknown };

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null;
}

function isArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function containsControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127) {
      return true;
    }
  }
  return false;
}

function readProperty(record: UnknownRecord, key: string): unknown {
  return record[key];
}

function readString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_TEXT_LENGTH) {
    throw new PairedSemanticValidationError(`${label} must be a bounded non-empty string`);
  }
  if (containsControlCharacter(value)) {
    throw new PairedSemanticValidationError(`${label} contains a control character`);
  }
  return value;
}

function readRenderLine(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length > MAX_TEXT_LENGTH) {
    throw new PairedSemanticValidationError(`${label} must be bounded text`);
  }
  if (containsControlCharacter(value)) {
    throw new PairedSemanticValidationError(`${label} contains a control character`);
  }
  return value;
}

function readInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new PairedSemanticValidationError(`${label} must be a safe integer`);
  }
  return value;
}

function readBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") {
    throw new PairedSemanticValidationError(`${label} must be a boolean`);
  }
  return value;
}

function readScenarioId(value: unknown, label: string): PairedScenarioId {
  if (value !== "stack-layout" && value !== "wrapped-text" && value !== "focus-input") {
    throw new PairedSemanticValidationError(`${label} is not a supported common scenario`);
  }
  return value;
}

function readLayoutRole(value: unknown, label: string): PairedExpectedLayoutNode["role"] {
  if (
    value !== "root" &&
    value !== "region" &&
    value !== "paragraph" &&
    value !== "button" &&
    value !== "input"
  ) {
    throw new PairedSemanticValidationError(`${label} has an unsupported role`);
  }
  return value;
}

function viewportForScenario(scenario: PairedScenario, value: unknown, label: string) {
  if (!isRecord(value)) {
    throw new PairedSemanticValidationError(`${label} must be an object`);
  }
  const columns = readInteger(readProperty(value, "columns"), `${label}.columns`);
  const rows = readInteger(readProperty(value, "rows"), `${label}.rows`);
  if (
    columns < 1 ||
    columns !== scenario.viewport.columns ||
    rows < 1 ||
    rows !== scenario.viewport.rows
  ) {
    throw new PairedSemanticValidationError(`${label} does not match the scenario viewport`);
  }
  return Object.freeze({ columns, rows });
}

function readRect(value: unknown, columns: number, rows: number, label: string) {
  if (!isRecord(value)) throw new PairedSemanticValidationError(`${label} must be an object`);
  const column = readInteger(readProperty(value, "column"), `${label}.column`);
  const row = readInteger(readProperty(value, "row"), `${label}.row`);
  const width = readInteger(readProperty(value, "width"), `${label}.width`);
  const height = readInteger(readProperty(value, "height"), `${label}.height`);
  if (
    column < 0 ||
    row < 0 ||
    width < 1 ||
    height < 1 ||
    column + width > columns ||
    row + height > rows
  ) {
    throw new PairedSemanticValidationError(`${label} is outside the scenario viewport`);
  }
  return Object.freeze({ column, height, row, width });
}

function readLayout(value: unknown, columns: number, rows: number) {
  if (!isArray(value) || value.length === 0 || value.length > MAX_LAYOUT_NODES) {
    throw new PairedSemanticValidationError("observation.layout must be a bounded non-empty array");
  }
  const ids = new Set<string>();
  return Object.freeze(
    value.map((entry, index) => {
      if (!isRecord(entry)) {
        throw new PairedSemanticValidationError(
          `observation.layout[${String(index)}] must be an object`,
        );
      }
      const label = `observation.layout[${String(index)}]`;
      const id = readString(readProperty(entry, "id"), `${label}.id`);
      const role = readLayoutRole(readProperty(entry, "role"), `${label}.role`);
      const nodeLabel = readString(readProperty(entry, "label"), `${label}.label`);
      if (id.length > MAX_ID_LENGTH) {
        throw new PairedSemanticValidationError(`${label}.id is too long`);
      }
      if (ids.has(id)) throw new PairedSemanticValidationError(`${label}.id is duplicated`);
      ids.add(id);
      return Object.freeze({
        id,
        label: nodeLabel,
        rect: readRect(readProperty(entry, "rect"), columns, rows, `${label}.rect`),
        role,
      });
    }),
  );
}

function readText(value: unknown) {
  if (!isArray(value) || value.length > MAX_TEXT_NODES) {
    throw new PairedSemanticValidationError("observation.text must be a bounded array");
  }
  const ids = new Set<string>();
  return Object.freeze(
    value.map((entry, index) => {
      if (!isRecord(entry)) {
        throw new PairedSemanticValidationError(
          `observation.text[${String(index)}] must be an object`,
        );
      }
      const label = `observation.text[${String(index)}]`;
      const id = readString(readProperty(entry, "id"), `${label}.id`);
      const text = readString(readProperty(entry, "value"), `${label}.value`);
      if (id.length > MAX_ID_LENGTH) {
        throw new PairedSemanticValidationError(`${label}.id is too long`);
      }
      if (ids.has(id)) throw new PairedSemanticValidationError(`${label}.id is duplicated`);
      ids.add(id);
      return Object.freeze({ id, value: text });
    }),
  );
}

function readRender(value: unknown, columns: number, rows: number) {
  if (!isRecord(value))
    throw new PairedSemanticValidationError("observation.render must be an object");
  const renderColumns = readInteger(readProperty(value, "columns"), "observation.render.columns");
  const renderRows = readInteger(readProperty(value, "rows"), "observation.render.rows");
  if (renderColumns !== columns || renderRows !== rows) {
    throw new PairedSemanticValidationError(
      "observation.render dimensions do not match the viewport",
    );
  }
  const lines = readProperty(value, "lines");
  if (!isArray(lines) || lines.length !== rows || lines.length > MAX_RENDER_LINES) {
    throw new PairedSemanticValidationError(
      "observation.render.lines must match the viewport height",
    );
  }
  return Object.freeze({
    columns,
    lines: Object.freeze(
      lines.map((line, index) => {
        const text = readRenderLine(line, `observation.render.lines[${String(index)}]`);
        if (text.length > columns) {
          throw new PairedSemanticValidationError(
            `observation.render.lines[${String(index)}] exceeds the viewport width`,
          );
        }
        return text;
      }),
    ),
    rows,
  });
}

function readInput(value: unknown) {
  if (!isArray(value))
    throw new PairedSemanticValidationError("observation.input must be an array");
  return Object.freeze(
    value.map((entry, index) => {
      if (!isRecord(entry)) {
        throw new PairedSemanticValidationError(
          `observation.input[${String(index)}] must be an object`,
        );
      }
      const label = `observation.input[${String(index)}]`;
      const key = readProperty(entry, "key");
      if (key !== "Enter" && key !== "Tab" && key !== "ArrowDown" && key !== "ArrowUp") {
        throw new PairedSemanticValidationError(`${label}.key is unsupported`);
      }
      const targetId = readString(readProperty(entry, "targetId"), `${label}.targetId`);
      const focusValue = readProperty(entry, "focusId");
      const focusId = focusValue === null ? null : readString(focusValue, `${label}.focusId`);
      const accepted = readBoolean(readProperty(entry, "accepted"), `${label}.accepted`);
      return Object.freeze({ accepted, focusId, key, targetId });
    }),
  );
}

function expectedLayout(scenario: PairedScenario, layout: ReturnType<typeof readLayout>): void {
  for (const expected of scenario.expected.layout) {
    const actual = layout.find((node) => node.id === expected.id);
    if (actual === undefined || actual.role !== expected.role || actual.label !== expected.label) {
      throw new PairedSemanticValidationError(`missing expected layout node ${expected.id}`);
    }
  }
}

function expectedText(scenario: PairedScenario, text: ReturnType<typeof readText>): void {
  for (const expected of scenario.expected.text) {
    const actual = text.find((node) => node.id === expected.id);
    if (actual === undefined || actual.value !== expected.value) {
      throw new PairedSemanticValidationError(`missing expected text node ${expected.id}`);
    }
  }
}

function expectedRender(scenario: PairedScenario, render: ReturnType<typeof readRender>): void {
  const nonEmptyLines = render.lines.filter((line) => line.length > 0).length;
  if (nonEmptyLines < scenario.expected.minimumNonEmptyRenderLines) {
    throw new PairedSemanticValidationError(
      "render output has too few non-empty lines for the scenario",
    );
  }
  const renderedText = render.lines.join("\n");
  for (const fragment of scenario.expected.renderIncludes) {
    if (!renderedText.includes(fragment)) {
      throw new PairedSemanticValidationError(`render output is missing ${fragment}`);
    }
  }
}

function expectedInput(scenario: PairedScenario, input: ReturnType<typeof readInput>): void {
  if (input.length !== scenario.expected.input.length) {
    throw new PairedSemanticValidationError("input trace length does not match the scenario");
  }
  for (let index = 0; index < scenario.expected.input.length; index += 1) {
    const expected: PairedExpectedInput | undefined = scenario.expected.input[index];
    const actual = input[index];
    if (
      expected === undefined ||
      actual === undefined ||
      actual.key !== expected.key ||
      actual.targetId !== expected.targetId ||
      actual.focusId !== expected.focusId ||
      actual.accepted !== expected.accepted
    ) {
      throw new PairedSemanticValidationError(`input trace differs at index ${String(index)}`);
    }
  }
}

function semanticHash(
  scenario: PairedScenario,
  layout: ReturnType<typeof readLayout>,
  text: ReturnType<typeof readText>,
  render: ReturnType<typeof readRender>,
  input: ReturnType<typeof readInput>,
): string {
  const witness: PairedJsonValue = {
    input: input.map((entry) => ({
      accepted: entry.accepted,
      focusId: entry.focusId,
      key: entry.key,
      targetId: entry.targetId,
    })),
    layout: layout
      .map((node) => ({
        id: node.id,
        label: node.label,
        rect: {
          column: node.rect.column,
          height: node.rect.height,
          row: node.rect.row,
          width: node.rect.width,
        },
        role: node.role,
      }))
      .toSorted((left, right) => left.id.localeCompare(right.id)),
    render: {
      columns: render.columns,
      lines: render.lines,
      rows: render.rows,
    },
    scenarioId: scenario.id,
    text: text
      .map((node) => ({ id: node.id, value: node.value }))
      .toSorted((left, right) => left.id.localeCompare(right.id)),
    viewport: { columns: render.columns, rows: render.rows },
  };
  return sha256CanonicalJson(witness);
}

export function canonicalJson(value: PairedJsonValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "number") {
    return JSON.stringify(value) ?? "null";
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    const array = value as readonly PairedJsonValue[];
    return `[${array.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  const object = value as { readonly [key: string]: PairedJsonValue };
  return `{${Object.keys(object)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key] ?? null)}`)
    .join(",")}}`;
}

export function sha256Text(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function validatePairedObservation(
  scenario: PairedScenario,
  value: unknown,
): PairedObservationValidation {
  try {
    if (!isRecord(value)) throw new PairedSemanticValidationError("observation must be an object");
    const scenarioId = readScenarioId(readProperty(value, "scenarioId"), "observation.scenarioId");
    if (scenarioId !== scenario.id) {
      throw new PairedSemanticValidationError("observation scenario ID does not match the fixture");
    }
    const viewport = viewportForScenario(
      scenario,
      readProperty(value, "viewport"),
      "observation.viewport",
    );
    const layout = readLayout(readProperty(value, "layout"), viewport.columns, viewport.rows);
    const text = readText(readProperty(value, "text"));
    const render = readRender(readProperty(value, "render"), viewport.columns, viewport.rows);
    const input = readInput(readProperty(value, "input"));
    expectedLayout(scenario, layout);
    expectedText(scenario, text);
    expectedRender(scenario, render);
    expectedInput(scenario, input);
    const semantic = semanticHash(scenario, layout, text, render, input);
    if (!HASH_PATTERN.test(semantic)) {
      throw new PairedSemanticValidationError("semantic hash generation failed");
    }
    return Object.freeze({
      ok: true as const,
      value: Object.freeze({ quality: 1 as const, semanticHash: semantic }),
    });
  } catch (cause: unknown) {
    const message =
      cause instanceof PairedSemanticValidationError
        ? cause.message
        : "unknown semantic validation failure";
    return Object.freeze({ error: message, ok: false as const });
  }
}

export function assertPairedObservation(
  scenario: PairedScenario,
  value: unknown,
): PairedSemanticWitness {
  const result = validatePairedObservation(scenario, value);
  if (!result.ok) throw new PairedSemanticValidationError(result.error);
  return result.value;
}
