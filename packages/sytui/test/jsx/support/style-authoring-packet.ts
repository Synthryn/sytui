import {
  STYLE_AUTHORING_DIGEST,
  STYLE_AUTHORING_REVISION,
  STYLE_AUTHORING_ROOT_TAGS,
  STYLE_AUTHORING_VALUE_TAGS as tags,
  STYLE_AUTHORING_NODE_FIELDS,
  STYLE_AUTHORING_NODE_REQUIRED,
  STYLE_AUTHORING_THEME_FIELDS,
  STYLE_AUTHORING_THEME_REQUIRED,
} from "../../../src/jsx/generated/style-authoring.ts";
import {
  snapshotStyleSource,
  StyleAuthoringEncodeError,
  type StyleSourceValue,
  type StyleSourceRecord,
} from "./style-authoring-snapshot.ts";

const utf8 = new TextEncoder();
const digest = Uint8Array.from(STYLE_AUTHORING_DIGEST.match(/../gu) ?? [], (byte) =>
  Number.parseInt(byte, 16),
);
type RootKind = keyof typeof STYLE_AUTHORING_ROOT_TAGS;

/** Internal data-only handoff; native semantic admission remains authoritative. */
export function encodeStyleAuthoring(kind: RootKind, input: unknown): Uint8Array {
  try {
    if (kind !== "node" && kind !== "theme")
      throw new StyleAuthoringEncodeError("style_authoring.root_field");
    const snapshot = snapshotStyleSource(input);
    if (snapshot.kind !== "record")
      throw new StyleAuthoringEncodeError("style_authoring.root_field");
    validateRoot(kind, snapshot);
    const output = new Uint8Array(41 + snapshot.size);
    const writer = new Writer(output);
    for (const byte of [83, 89, 83, 65]) writer.byte(byte);
    writer.u16(STYLE_AUTHORING_REVISION.major);
    writer.u16(STYLE_AUTHORING_REVISION.minor);
    for (const byte of digest) writer.byte(byte);
    writer.byte(STYLE_AUTHORING_ROOT_TAGS[kind]);
    writer.value(snapshot);
    return output;
  } catch (error) {
    if (error instanceof StyleAuthoringEncodeError) throw error;
    throw new StyleAuthoringEncodeError("style_authoring.value");
  }
}

function validateRoot(kind: RootKind, root: StyleSourceRecord): void {
  const fields: Readonly<Record<string, string>> =
    kind === "node" ? STYLE_AUTHORING_NODE_FIELDS : STYLE_AUTHORING_THEME_FIELDS;
  const required: readonly string[] =
    kind === "node" ? STYLE_AUTHORING_NODE_REQUIRED : STYLE_AUTHORING_THEME_REQUIRED;
  for (const key of root.keys) {
    if (!Object.hasOwn(fields, key))
      throw new StyleAuthoringEncodeError("style_authoring.root_field");
  }
  for (const { key, value } of root.entries) {
    const shape = fields[key];
    const valid =
      shape === "text"
        ? value.kind === "text"
        : shape === "record"
          ? value.kind === "record"
          : (shape === "text-or-text-list" && value.kind === "text") ||
            ((shape === "text-list" || shape === "text-or-text-list") &&
              value.kind === "list" &&
              value.items.every((item) => item.kind === "text"));
    if (!valid) throw new StyleAuthoringEncodeError("style_authoring.root_field");
  }
  for (const key of required) {
    if (!root.entries.some((entry) => entry.key === key))
      throw new StyleAuthoringEncodeError("style_authoring.root_field");
  }
}

class Writer {
  readonly #output: Uint8Array;
  readonly #view: DataView;
  #position = 0;
  constructor(output: Uint8Array) {
    this.#output = output;
    this.#view = new DataView(output.buffer);
  }
  byte(value: number): void {
    this.#view.setUint8(this.#position, value);
    this.#position += 1;
  }
  u16(value: number): void {
    this.#view.setUint16(this.#position, value, true);
    this.#position += 2;
  }
  #u32(value: number): void {
    this.#view.setUint32(this.#position, value, true);
    this.#position += 4;
  }
  #text(value: string, bytes: number): void {
    this.#u32(bytes);
    utf8.encodeInto(value, this.#output.subarray(this.#position, this.#position + bytes));
    this.#position += bytes;
  }
  value(value: StyleSourceValue): void {
    switch (value.kind) {
      case "boolean":
        this.byte(value.value ? tags.true : tags.false);
        return;
      case "number":
        this.byte(tags.number);
        this.#view.setFloat64(this.#position, value.value, true);
        this.#position += 8;
        return;
      case "text":
        this.byte(tags.text);
        this.#text(value.value, value.bytes);
        return;
      case "list":
        this.byte(tags.list);
        this.#u32(value.size - 9);
        this.#u32(value.items.length);
        for (const item of value.items) this.value(item);
        return;
      case "record":
        this.byte(tags.record);
        this.#u32(value.size - 9);
        this.#u32(value.entries.length);
        for (const entry of value.entries) {
          this.#text(entry.key, entry.bytes);
          this.value(entry.value);
        }
    }
  }
}
