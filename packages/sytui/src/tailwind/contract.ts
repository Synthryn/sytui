/** Official CSS records; values remain CSS, never terminal-resolved values. */
import { isUnknownArray } from "../runtime/guards.ts";

export const RECORD_LIMITS = {
  packetBytes: 262144,
  textBytes: 8192,
  declarations: 256,
  defaults: 256,
  conditionNodes: 128,
  conditionDepth: 16,
  children: 32,
  programs: 256,
} as const;
/** Media features the native condition engine evaluates (terminal evidence, not browser media). */
const MEDIA_FEATURES = [
  "min-columns",
  "max-columns",
  "grid",
  "prefers-reduced-motion",
  "dark",
  "hover",
  "pointer-fine",
  "pointer-coarse",
  "pointer-none",
  "orientation-portrait",
  "forced-colors",
  "prefers-contrast-more",
  "prefers-contrast-less",
  "print",
] as const;
export type MediaFeature = (typeof MEDIA_FEATURES)[number];
export const STATES = [
  "hover",
  "focus",
  "focus-visible",
  "focus-within",
  "active",
  "disabled",
  "selected",
  "checked",
  "expanded",
  "visited",
  "required",
  "invalid",
  "valid",
  "optional",
  "user-invalid",
  "user-valid",
  "empty",
  "first",
  "last",
  "odd",
  "even",
] as const;
/** `:nth-child(An+B)` and `:nth-last-child(An+B)`, spelled `nth(A,B)` and `nth-last(A,B)`. */
type NthState = `${"nth" | "nth-last"}(${number},${number})`;
const NTH_STATE = /^nth(?:-last)?\(-?\d{1,6},-?\d{1,6}\)$/u;
/** group/peer match a marked ancestor/preceding sibling; the others match any such relative. */
const RELATIONS = ["group", "peer", "ancestor", "child", "descendant"] as const;
type Relation = (typeof RELATIONS)[number];
const SUBJECTS = ["self", "child", "descendant"] as const;
type Subject = (typeof SUBJECTS)[number];
const ATTRIBUTE_OPERATORS = [
  "present",
  "equal",
  "includes",
  "prefix",
  "suffix",
  "substring",
] as const;
type AttributeOperator = (typeof ATTRIBUTE_OPERATORS)[number];
export type Condition =
  | { kind: "and" | "or"; children: readonly Condition[] }
  | { kind: "not"; inner: Condition }
  | { kind: "state"; name: (typeof STATES)[number] | NthState }
  | {
      kind: "attr";
      namespace: "aria" | "data" | "html";
      name: string;
      op: AttributeOperator;
      value: string;
    }
  | { kind: "relation"; relation: Relation; name: string; inner: Condition }
  | {
      kind: "media";
      feature: MediaFeature;
      value: number;
    }
  | { kind: "container"; name: string; minColumns: number; maxColumns: number }
  | { kind: "supports"; query: string };
export interface Declaration {
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
  /** Empty means unlayered; otherwise the full dotted CSS layer name. */
  readonly cssLayer: string;
  readonly specificity: readonly [number, number, number];
  readonly ruleOrder: number;
}
export interface ProgramRecord {
  readonly programId: number;
  readonly origin: "class" | "inline";
  readonly candidate: string;
  readonly declarations: readonly Declaration[];
  /** Evaluated at the node the program is attached to. */
  readonly conditions: Condition;
  /** Which node the declarations style: the attached node, its children or its descendants. */
  readonly subject: Subject;
  /** Evaluated at each styled child/descendant; `and` of nothing when `subject` is `self`. */
  readonly filter: Condition;
  readonly customPropertyDefaults: readonly { name: string; value: string; inherits: boolean }[];
  readonly source: { compiler: "tailwindcss@4.3.5"; stylesheet: string; selector: string };
}

export type RecordContractCode =
  | "tailwind_record.limit"
  | "tailwind_record.value"
  | "tailwind_record.revision"
  | "tailwind_record.truncated"
  | "tailwind_record.trailing";
export class RecordContractError extends Error {
  readonly code: RecordContractCode;
  constructor(code: RecordContractCode) {
    super(code);
    this.code = code;
  }
}
function fail(code: RecordContractCode): never {
  throw new RecordContractError(code);
}
function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    fail("tailwind_record.value");
  return Object.fromEntries(Object.entries(value));
}
function keys(value: Record<string, unknown>, names: readonly string[]): void {
  if (
    Object.keys(value).length !== names.length ||
    names.some((name) => !Object.hasOwn(value, name))
  )
    fail("tailwind_record.value");
}
function uint(value: unknown, max = 0xffffffff): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max)
    fail("tailwind_record.value");
  return value;
}
/** Lone surrogates cannot be encoded as UTF-8 text on the wire. */
function text(value: unknown): string {
  if (typeof value !== "string" || !value.isWellFormed() || value.includes("\0"))
    fail("tailwind_record.value");
  if (new TextEncoder().encode(value).length > RECORD_LIMITS.textBytes)
    fail("tailwind_record.limit");
  return value;
}
function bool(value: unknown): boolean {
  if (typeof value !== "boolean") fail("tailwind_record.value");
  return value;
}
function list(value: unknown, max: number): readonly unknown[] {
  if (!isUnknownArray(value)) fail("tailwind_record.value");
  if (value.length > max) fail("tailwind_record.limit");
  return value;
}
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  const result = text(value);
  const found = choices.find((item) => item === result);
  if (found === undefined) fail("tailwind_record.value");
  return found;
}
function isNthState(value: unknown): value is NthState {
  return typeof value === "string" && NTH_STATE.test(value);
}
function condition(value: unknown, depth: number, budget: { nodes: number }): Condition {
  if (depth > RECORD_LIMITS.conditionDepth || ++budget.nodes > RECORD_LIMITS.conditionNodes)
    fail("tailwind_record.limit");
  const v = object(value);
  switch (v.kind) {
    case "and":
    case "or": {
      keys(v, ["kind", "children"]);
      return {
        kind: v.kind,
        children: list(v.children, RECORD_LIMITS.children).map((child) =>
          condition(child, depth + 1, budget),
        ),
      };
    }
    case "not":
      keys(v, ["kind", "inner"]);
      return { kind: "not", inner: condition(v.inner, depth + 1, budget) };
    case "state":
      keys(v, ["kind", "name"]);
      return {
        kind: "state",
        name: isNthState(v.name) ? v.name : choice(v.name, STATES),
      };
    case "attr":
      keys(v, ["kind", "namespace", "name", "op", "value"]);
      return {
        kind: "attr",
        namespace: choice(v.namespace, ["aria", "data", "html"]),
        name: text(v.name),
        op: choice(v.op, ATTRIBUTE_OPERATORS),
        value: text(v.value),
      };
    case "relation":
      keys(v, ["kind", "relation", "name", "inner"]);
      return {
        kind: "relation",
        relation: choice(v.relation, RELATIONS),
        name: text(v.name),
        inner: condition(v.inner, depth + 1, budget),
      };
    case "media":
      keys(v, ["kind", "feature", "value"]);
      return {
        kind: "media",
        feature: choice(v.feature, MEDIA_FEATURES),
        value: uint(v.value),
      };
    case "container": {
      keys(v, ["kind", "name", "minColumns", "maxColumns"]);
      const minColumns = uint(v.minColumns),
        maxColumns = uint(v.maxColumns);
      if (minColumns > maxColumns) fail("tailwind_record.value");
      return { kind: "container", name: text(v.name), minColumns, maxColumns };
    }
    case "supports":
      keys(v, ["kind", "query"]);
      return { kind: "supports", query: text(v.query) };
    default:
      return fail("tailwind_record.value");
  }
}
/** Records this module built: they are deeply read-only, so checking one again finds the same. */
const validated = new WeakSet<object>();

function isValidated(value: unknown): value is ProgramRecord {
  return typeof value === "object" && value !== null && validated.has(value);
}

export function validateProgramRecord(value: unknown): ProgramRecord {
  if (isValidated(value)) return value;
  const v = object(value);
  keys(v, [
    "programId",
    "origin",
    "candidate",
    "declarations",
    "conditions",
    "subject",
    "filter",
    "customPropertyDefaults",
    "source",
  ]);
  const programId = uint(v.programId);
  if (programId === 0) fail("tailwind_record.value");
  const source = object(v.source);
  keys(source, ["compiler", "stylesheet", "selector"]);
  const defaults = new Set<string>();
  const subject = choice(v.subject, SUBJECTS);
  const filter = condition(v.filter, 1, { nodes: 0 });
  if (subject === "self" && !(filter.kind === "and" && filter.children.length === 0)) {
    fail("tailwind_record.value");
  }
  const record: ProgramRecord = {
    programId,
    origin: choice(v.origin, ["class", "inline"]),
    candidate: text(v.candidate),
    declarations: list(v.declarations, RECORD_LIMITS.declarations).map((entry) => {
      const d = object(entry);
      keys(d, ["property", "value", "important", "cssLayer", "specificity", "ruleOrder"]);
      const s = list(d.specificity, 3);
      if (s.length !== 3) fail("tailwind_record.value");
      return {
        property: text(d.property),
        value: text(d.value),
        important: bool(d.important),
        cssLayer: text(d.cssLayer),
        specificity: [uint(s[0], 65535), uint(s[1], 65535), uint(s[2], 65535)],
        ruleOrder: uint(d.ruleOrder),
      };
    }),
    conditions: condition(v.conditions, 1, { nodes: 0 }),
    subject,
    filter,
    customPropertyDefaults: list(v.customPropertyDefaults, RECORD_LIMITS.defaults).map((entry) => {
      const d = object(entry);
      keys(d, ["name", "value", "inherits"]);
      const name = text(d.name);
      if (!name.startsWith("--") || defaults.has(name)) fail("tailwind_record.value");
      defaults.add(name);
      return { name, value: text(d.value), inherits: bool(d.inherits) };
    }),
    source: {
      compiler: choice(source.compiler, ["tailwindcss@4.3.5"]),
      stylesheet: text(source.stylesheet),
      selector: text(source.selector),
    },
  };
  validated.add(record);
  return record;
}
const KINDS = [
  "and",
  "or",
  "not",
  "state",
  "attr",
  "relation",
  "media",
  "container",
  "supports",
] as const;
/** "SYTP", then the packet revision. */
const PACKET_HEADER = [83, 89, 84, 80, 0, 0, 4, 0];
/** Where the program id stands in a packet, after the header. */
const PROGRAM_ID_AT = PACKET_HEADER.length;
/** The packets records were decoded from, so that encoding one of them costs nothing. */
const prepared = new WeakMap<object, Uint8Array>();

/** The record of a packet encoded ahead, under `programId`. */
export function decodePreparedRecord(packet: string, programId: number): ProgramRecord {
  const bytes = new Uint8Array(Buffer.from(packet, "base64"));
  if (bytes.length < PROGRAM_ID_AT + 4) fail("tailwind_record.value");
  new DataView(bytes.buffer).setUint32(PROGRAM_ID_AT, programId, true);
  const record = decodeProgramRecord(bytes);
  prepared.set(record, bytes);
  return record;
}

/** Fixed-field little-endian packet; no JSON parser or serde in the native hot path. */
export function encodeProgramRecord(input: unknown): Uint8Array {
  const ready = typeof input === "object" && input !== null ? prepared.get(input) : undefined;
  if (ready !== undefined) return ready;
  const v = validateProgramRecord(input),
    bytes = [...PACKET_HEADER];
  const u32 = (n: number): void => {
    for (let i = 0; i < 4; i++) bytes.push((n >>> (i * 8)) & 255);
  };
  const str = (s: string): void => {
    const b = new TextEncoder().encode(s);
    if (bytes.length + 4 + b.length > RECORD_LIMITS.packetBytes) fail("tailwind_record.limit");
    u32(b.length);
    for (const n of b) bytes.push(n);
  };
  const cond = (c: Condition): void => {
    bytes.push(KINDS.indexOf(c.kind));
    switch (c.kind) {
      case "and":
      case "or":
        u32(c.children.length);
        for (const child of c.children) cond(child);
        break;
      case "not":
        cond(c.inner);
        break;
      case "state":
        str(c.name);
        break;
      case "attr":
        str(c.namespace);
        str(c.name);
        str(c.op);
        str(c.value);
        break;
      case "relation":
        str(c.relation);
        str(c.name);
        cond(c.inner);
        break;
      case "media":
        str(c.feature);
        u32(c.value);
        break;
      case "container":
        str(c.name);
        u32(c.minColumns);
        u32(c.maxColumns);
        break;
      case "supports":
        str(c.query);
        break;
    }
  };
  u32(v.programId);
  str(v.origin);
  str(v.candidate);
  u32(v.declarations.length);
  for (const d of v.declarations) {
    str(d.property);
    str(d.value);
    bytes.push(Number(d.important));
    str(d.cssLayer);
    for (const n of d.specificity) u32(n);
    u32(d.ruleOrder);
  }
  cond(v.conditions);
  str(v.subject);
  cond(v.filter);
  u32(v.customPropertyDefaults.length);
  for (const d of v.customPropertyDefaults) {
    str(d.name);
    str(d.value);
    bytes.push(Number(d.inherits));
  }
  str(v.source.compiler);
  str(v.source.stylesheet);
  str(v.source.selector);
  if (bytes.length > RECORD_LIMITS.packetBytes) fail("tailwind_record.limit");
  return Uint8Array.from(bytes);
}

export function decodeProgramRecord(bytes: Uint8Array): ProgramRecord {
  if (bytes.length > RECORD_LIMITS.packetBytes) fail("tailwind_record.limit");
  let offset = 0,
    nodes = 0;
  const take = (count: number): Uint8Array => {
    if (offset + count > bytes.length) fail("tailwind_record.truncated");
    const result = bytes.subarray(offset, offset + count);
    offset += count;
    return result;
  };
  const byte = (): number => {
    const b = take(1)[0];
    if (b === undefined) fail("tailwind_record.truncated");
    return b;
  };
  const u32 = (): number => {
    const b = take(4);
    return new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
  };
  const count = (max: number): number => {
    const n = u32();
    if (n > max) fail("tailwind_record.limit");
    return n;
  };
  const str = (): string => {
    const b = take(count(RECORD_LIMITS.textBytes));
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b);
    } catch (error: unknown) {
      if (error instanceof TypeError) return fail("tailwind_record.value");
      throw error;
    }
  };
  const boolean = (): boolean => {
    const n = byte();
    if (n > 1) fail("tailwind_record.value");
    return n === 1;
  };
  const cond = (depth: number): unknown => {
    if (depth > RECORD_LIMITS.conditionDepth || ++nodes > RECORD_LIMITS.conditionNodes)
      fail("tailwind_record.limit");
    const kind = KINDS[byte()];
    if (kind === undefined) return fail("tailwind_record.value");
    switch (kind) {
      case "and":
      case "or":
        return {
          kind,
          children: Array.from({ length: count(RECORD_LIMITS.children) }, () => cond(depth + 1)),
        };
      case "not":
        return { kind, inner: cond(depth + 1) };
      case "state":
        return { kind, name: str() };
      case "attr":
        return { kind, namespace: str(), name: str(), op: str(), value: str() };
      case "relation":
        return { kind, relation: str(), name: str(), inner: cond(depth + 1) };
      case "media":
        return { kind, feature: str(), value: u32() };
      case "container":
        return { kind, name: str(), minColumns: u32(), maxColumns: u32() };
      case "supports":
        return { kind, query: str() };
      default:
        return fail("tailwind_record.value");
    }
  };
  if (!take(PACKET_HEADER.length).every((b, i) => b === PACKET_HEADER[i]))
    fail("tailwind_record.revision");
  const programId = u32(),
    origin = str(),
    candidate = str();
  const declarations = Array.from({ length: count(RECORD_LIMITS.declarations) }, () => ({
    property: str(),
    value: str(),
    important: boolean(),
    cssLayer: str(),
    specificity: [u32(), u32(), u32()],
    ruleOrder: u32(),
  }));
  const conditions = cond(1);
  const subject = str();
  nodes = 0;
  const filter = cond(1);
  const customPropertyDefaults = Array.from({ length: count(RECORD_LIMITS.defaults) }, () => ({
    name: str(),
    value: str(),
    inherits: boolean(),
  }));
  const source = { compiler: str(), stylesheet: str(), selector: str() };
  if (offset !== bytes.length) fail("tailwind_record.trailing");
  return validateProgramRecord({
    programId,
    origin,
    candidate,
    declarations,
    conditions,
    subject,
    filter,
    customPropertyDefaults,
    source,
  });
}
