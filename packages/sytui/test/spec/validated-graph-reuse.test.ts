import { describe, expect, it } from "vitest";

import { normalizeJsonValue, type JsonValue } from "../../src/spec/json.ts";
import { getContractSchemaDocument } from "../../src/spec/schema-documents.ts";
import type { JsonSchemaNode } from "../../src/spec/schema-types.ts";
import { validateContractValue } from "../../src/spec/validation.ts";
import { validateSchemaNode } from "../../src/spec/validation-schema.ts";
import { MAX_SCHEMA_DEPTH } from "../../src/spec/validation-shared.ts";

type Cell = Record<string, unknown>;

const DEFAULT_STYLE = Object.freeze({
  id: "0",
  foreground: "default",
  background: "default",
  attributes: Object.freeze([]),
});

const EMPTY_CELL = Object.freeze({ kind: "empty", styleId: "0", linkId: null });

function frame(
  cells: readonly unknown[],
  styles: readonly unknown[] = [DEFAULT_STYLE],
): Record<string, unknown> {
  return {
    spec: { contractId: "CellFrame", revision: "0.6" },
    frameId: "1",
    sceneRevision: "1",
    columns: cells.length,
    rows: 1,
    unicodeProfileHash: "a".repeat(64),
    themeProfileHash: "b".repeat(64),
    cursor: null,
    styles,
    links: [],
    spans: [],
    cells,
    frameHash: "c".repeat(64),
  };
}

function receivedOf(result: ReturnType<typeof validateContractValue>): readonly string[] {
  return result.ok ? [] : result.error.received;
}

function cellFrameDefinition(name: string): { document: object; schema: JsonSchemaNode } {
  const document = getContractSchemaDocument("CellFrame");
  const schema = document.$defs[name];
  if (schema === undefined) throw new Error(`CellFrame definition ${name} is missing`);
  return { document, schema };
}

function normalizedOrThrow(value: unknown, limits?: Parameters<typeof normalizeJsonValue>[1]) {
  const result = normalizeJsonValue(value, limits);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("validation of previously admitted immutable graphs", () => {
  it("admits a frozen cell against one schema without admitting it against another", () => {
    const frameCell = cellFrameDefinition("FrameCell").schema;
    const cellLink = cellFrameDefinition("CellLink").schema;
    const document = getContractSchemaDocument("CellFrame");
    const value = normalizedOrThrow(EMPTY_CELL);

    expect(validateSchemaNode(frameCell, value, document, "$", 0)).toBeNull();
    expect(validateSchemaNode(frameCell, value, document, "$", 0)).toBeNull();
    expect(validateSchemaNode(cellLink, value, document, "$", 0)).not.toBeNull();
    expect(validateSchemaNode(frameCell, value, document, "$", 0)).toBeNull();
  });

  it("does not reuse a shallow verdict when the graph starts too deep for the schema", () => {
    const frameCell = cellFrameDefinition("FrameCell").schema;
    const document = getContractSchemaDocument("CellFrame");
    const value = normalizedOrThrow(Object.freeze({ kind: "head", spanId: "1" }));

    expect(validateSchemaNode(frameCell, value, document, "$", 0)).toBeNull();
    expect(validateSchemaNode(frameCell, value, document, "$", MAX_SCHEMA_DEPTH)).not.toBeNull();
  });

  it("keeps cross-reference checks for a frame built from admitted cells", () => {
    const continuation = Object.freeze({ kind: "continuation", spanId: "9", headOffset: 1 });

    expect(validateContractValue("CellFrame", frame([continuation])).ok).toBe(false);
    expect(validateContractValue("CellFrame", frame([continuation])).ok).toBe(false);
  });

  it("never trusts a mutable object, so a later mutation is re-validated", () => {
    const style: Cell = { id: "0", foreground: "default", background: "default", attributes: [] };
    expect(validateContractValue("CellFrame", frame([EMPTY_CELL], [style])).ok).toBe(true);

    style.foreground = "#123456";

    expect(validateContractValue("CellFrame", frame([EMPTY_CELL], [style])).ok).toBe(false);
  });

  it("does not trust a frozen container that holds a mutable child", () => {
    const attributes: string[] = [];
    const styles = Object.freeze([Object.freeze({ ...DEFAULT_STYLE, attributes })]);
    expect(validateContractValue("CellFrame", frame([EMPTY_CELL], styles)).ok).toBe(true);

    attributes.push("not-an-attribute");

    expect(validateContractValue("CellFrame", frame([EMPTY_CELL], styles)).ok).toBe(false);
  });

  it("reports the failing path of a rejected cell and of a rejected nested field", () => {
    expect(validateContractValue("CellFrame", frame([EMPTY_CELL, EMPTY_CELL])).ok).toBe(true);

    const badCell = validateContractValue("CellFrame", frame([EMPTY_CELL, { kind: "head" }]));
    expect(receivedOf(badCell)).toEqual(["<invalid-at:$.cells[1]>"]);

    const badStyle = frame([EMPTY_CELL], [{ ...DEFAULT_STYLE, foreground: "#123456" }]);
    expect(receivedOf(validateContractValue("CellFrame", badStyle))).toEqual([
      "<invalid-at:$.styles[0].foreground>",
    ]);
  });
});

describe("normalization of previously admitted immutable graphs", () => {
  const frozenFive = Object.freeze({ list: Object.freeze([1, 2, 3, 4, 5]) });
  const limitExceeded = { ok: false, error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" } };

  it("still applies the limits of each call to an admitted graph", () => {
    expect(normalizeJsonValue(frozenFive).ok).toBe(true);

    expect(normalizeJsonValue(frozenFive, { maxArrayLength: 4 })).toMatchObject(limitExceeded);
    expect(normalizeJsonValue(frozenFive, { maxObjectEntries: 0 })).toMatchObject(limitExceeded);
    expect(normalizeJsonValue(frozenFive, { maxSerializedBytes: 8 })).toMatchObject(limitExceeded);
    expect(normalizeJsonValue(frozenFive, { maxSerializedBytes: 64 }).ok).toBe(true);
  });

  it("counts the depth of an admitted graph toward the enclosing nesting limit", () => {
    let deep: JsonValue = 0;
    for (let level = 0; level < 300; level += 1) deep = Object.freeze({ next: deep });
    expect(normalizeJsonValue(deep).ok).toBe(true);

    let wrapped: JsonValue = deep;
    for (let level = 0; level < 300; level += 1) wrapped = { next: wrapped };

    expect(normalizeJsonValue(wrapped)).toMatchObject(limitExceeded);
  });

  it("returns plain frozen JSON for null-prototype and mutable inputs", () => {
    const nullPrototype: Record<string, number> = { a: 1 };
    Reflect.setPrototypeOf(nullPrototype, null);
    Object.freeze(nullPrototype);
    const mutable = { a: [1, 2] };

    for (const input of [nullPrototype, mutable]) {
      const normalized = normalizedOrThrow(input);
      expect(normalized).toEqual(input);
      expect(Object.isFrozen(normalized)).toBe(true);
      expect(Object.getPrototypeOf(normalized)).toBe(Object.prototype);
    }

    mutable.a.push(3);

    expect(normalizedOrThrow(mutable)).toEqual({ a: [1, 2, 3] });
  });
});
