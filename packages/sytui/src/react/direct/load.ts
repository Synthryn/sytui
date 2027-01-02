import { Buffer } from "node:buffer";
import {
  ELEMENT_RESERVES,
  MAX_ELEMENTS,
  MAX_FRAME_BYTES,
  MAX_TEXT_BYTES,
  MAX_WAITING_BYTES,
  ReactHostError,
} from "../host-props.ts";
import type { SliceMutation } from "../../jsx/index.ts";
import type { DirectInstance } from "./contract.ts";
import type { ElementRoom } from "./element-room.ts";
import { isReserved } from "./props.ts";

// What the native session charges, rounded up; a test compares the sums with what it refuses.
/** A decoded mutation. */
const RECORD_BYTES = 96;
/** An element's target binding and style state, which every commit holds for the whole tree. */
const ELEMENT_BYTES = 240;
/** One `data-*` attribute in a style state. */
const DATA_BYTES = 1_120;
/** The encoded creation with the program list, or the mark of a loose text. */
const CREATED_BYTES = 104;
const CREATED_RECORDS = 2;
/** Putting an element before one that is there already. */
const INSERT_BYTES = 76;
/** An encoded property without its name and value. */
const PROPERTY_BYTES = 38;
/** What an input is given besides its props: its semantics, caret and viewport. */
const INPUT_RECORDS = 8;
/** The program of one inline style, and of each character of its declarations. */
const STYLE_BYTES = 512;
const STYLE_CHARACTER_BYTES = 16;
/** A frame names the programs of a `className` once, in this much for each of its characters. */
const CLASS_CHARACTER_BYTES = 16;
/** The name and the value an element with a role has without a text of its own: the role, twice. */
const ROLE_BYTES = 48;
/** Kept for what is not of an element: class programs, themes, the frame itself. */
const WAITING_SLACK = 4 * 1024 * 1024;
const FRAME_SLACK = 1024 * 1024;

type Weighed = Pick<DirectInstance, "kind" | "props" | "text">;

/** Whether an element is new in the next frame, and in an element that is there already. */
export type Arrival = "mounted" | "new" | "inserted";

const isScalar = (value: unknown): boolean =>
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean" ||
  typeof value === "bigint";

const bytesOf = (value: unknown): number =>
  typeof value === "string" ? Buffer.byteLength(value, "utf8") : 8;

function styleCharacters(style: unknown): number {
  let count = 0;
  if (typeof style !== "object" || style === null) return count;
  for (const [name, value] of Object.entries(style))
    count += name.length + (typeof value === "string" ? value.length : 8);
  return count;
}

interface Frame {
  readonly records: number;
  readonly sent: number;
  readonly programs: number;
}
const NO_FRAME: Frame = Object.freeze({ records: 0, sent: 0, programs: 0 });

/** What elements take of the limits of an app: as long as they are mounted, and of the next frame. */
export class Load {
  elements = 0;
  /** Bytes of text, as often as the accessible tree repeats it. */
  text = 0;
  context = 0;
  /** Of the next frame: its mutations, and their encoded bytes. */
  records = 0;
  sent = 0;
  /** The encoded programs of its `className`s. */
  programs = 0;
  #taken: Frame = NO_FRAME;
  /** The `className`s of the next frame. */
  readonly #classes = new Set<unknown>();

  /** Adds an element, or with -1 takes it off. */
  add({ kind, props, text }: Weighed, arrival: Arrival, sign: 1 | -1 = 1): void {
    if (kind === "scope") return;
    const own = text === null ? 0 : bytesOf(text);
    const isInput = kind === "input";
    let records = isInput ? CREATED_RECORDS + INPUT_RECORDS : CREATED_RECORDS;
    let strings = isInput ? own * 2 : 0;
    let context = ELEMENT_BYTES;
    let spoken = 0;
    for (const name in props) {
      const value = props[name];
      if (name === "children" || value === undefined || value === null) continue;
      if (name === "style") {
        records += 1;
        strings += STYLE_BYTES + styleCharacters(value) * STYLE_CHARACTER_BYTES;
      } else if (name === "className") {
        const bytes = bytesOf(value);
        records += 1;
        strings += bytes;
        if (arrival !== "mounted" && !this.#classes.has(value)) {
          this.#classes.add(value);
          this.programs += bytes * CLASS_CHARACTER_BYTES;
        }
      } else if (name === "semantics") {
        const bytes = Object.values(value).reduce<number>((sum, part) => sum + bytesOf(part), 0);
        spoken += bytes;
        strings += bytes;
      } else if (isReserved(kind, name)) {
        continue;
      } else if (isScalar(value)) {
        const bytes = name.length + bytesOf(value);
        records += 1;
        strings += bytes;
        if (name.startsWith("data-")) context += DATA_BYTES + bytes;
        else if (!isInput || !name.toLowerCase().endsWith("value")) spoken += bytes;
      } else if (value instanceof Uint8Array) {
        records += 1;
        strings += name.length + value.byteLength;
      }
    }
    const isNamed = isInput || props.role !== undefined || props.semanticRole !== undefined;
    this.elements += sign;
    this.text += sign * (isNamed ? (isInput ? 4 : 3) * own + 2 * spoken + ROLE_BYTES : own);
    this.context += sign * context;
    if (arrival === "mounted") return;
    if (arrival === "inserted") {
      this.records += sign;
      this.sent += sign * INSERT_BYTES;
    }
    this.records += sign * records;
    this.sent +=
      sign * (own + strings + CREATED_BYTES + (records - CREATED_RECORDS) * PROPERTY_BYTES);
  }

  /** Adds `part` of another load, or with a negative one takes it off. */
  merge(other: Load, part: number): void {
    this.elements += other.elements * part;
    this.text += other.text * part;
    this.context += other.context * part;
    this.records += other.records * part;
    this.sent += other.sent * part;
    this.programs += other.programs * part;
  }

  become(other: Load): void {
    this.merge(this, -1);
    this.merge(other, 1);
  }

  /** Counts what waits for the next frame by its mutations, beside those taken for it already. */
  measureFrame(operations: readonly SliceMutation[]): void {
    this.records = this.#taken.records + operations.length;
    this.sent = this.#taken.sent + bytesIn(operations);
  }

  /** What is counted now is taken, and not on its way yet: more may join it. */
  takeFrame(): void {
    this.#taken = { records: this.records, sent: this.sent, programs: this.programs };
    this.#classes.clear();
  }

  /** Mutations that were on their way come back: the next frame carries them. */
  returnFrame(operations: readonly SliceMutation[]): void {
    const bytes = bytesIn(operations);
    const { records, sent, programs } = this.#taken;
    this.records += operations.length;
    this.sent += bytes;
    this.#taken = { records: records + operations.length, sent: sent + bytes, programs };
  }

  /** What was taken is on its way. */
  sentFrame(): void {
    this.records -= this.#taken.records;
    this.sent -= this.#taken.sent;
    this.programs -= this.#taken.programs;
    this.#taken = NO_FRAME;
  }
}

/** At least the encoded size of a mutation the sink writes. */
function encodedBytes(operation: SliceMutation): number {
  const { kind } = operation;
  if (kind === "create-text" || kind === "set-text") return INSERT_BYTES + bytesOf(operation.text);
  if (kind === "attach-programs") return INSERT_BYTES + operation.programIds.length * 4;
  if (kind === "remove-property") return PROPERTY_BYTES + operation.name.length;
  if (kind !== "set-property") return INSERT_BYTES;
  const { value } = operation.value;
  const bytes = value instanceof Uint8Array ? value.byteLength : bytesOf(value);
  return PROPERTY_BYTES + operation.name.length + bytes;
}

const bytesIn = (operations: readonly SliceMutation[]): number =>
  operations.reduce((sum, operation) => sum + encodedBytes(operation), 0);

/** The encoded bytes of the next frame. */
export const frameBytes = (mounted: Load, built: Load): number =>
  mounted.sent + built.sent + mounted.programs + built.programs;

/** What the engine holds for a commit with all of this in it. */
export function waitingBytes(mounted: Load, built: Load): number {
  const records = mounted.records + built.records;
  return mounted.context + built.context + records * RECORD_BYTES + frameBytes(mounted, built);
}

/** The most shares that content leaves free, of {@link ELEMENT_RESERVES}. */
export const MOST_SHARES = 20;

/** What is limited. */
export type Measure = "elements" | "text" | "frame" | "waiting";

const MOST: Readonly<Record<Measure, number>> = {
  elements: MAX_ELEMENTS,
  text: MAX_TEXT_BYTES,
  frame: MAX_FRAME_BYTES - FRAME_SLACK,
  waiting: MAX_WAITING_BYTES - WAITING_SLACK,
};

/** How much there may be of `measure` when `shares` stay free. */
const limitOf = (measure: Measure, shares: number): number =>
  Math.floor(MOST[measure] * (1 - shares / ELEMENT_RESERVES));

/** How much there is of `measure` in both together. */
function amountOf(measure: Measure, mounted: Load, built: Load): number {
  if (measure === "frame") return frameBytes(mounted, built);
  if (measure === "waiting") return waitingBytes(mounted, built);
  return mounted[measure] + built[measure];
}

const MEASURES: readonly Measure[] = ["elements", "text", "frame", "waiting"];
const NAMES: Readonly<Record<Measure, string>> = {
  elements: "elements",
  text: "bytes of text",
  frame: "bytes of new content in one frame",
  waiting: "bytes waiting for the engine",
};

/** What passes its limit when `mounted` and `built` come together and `shares` stay free, or null. */
export function excess(mounted: Load, built: Load, shares: number): Measure | null {
  for (const measure of MEASURES)
    if (amountOf(measure, mounted, built) > limitOf(measure, shares)) return measure;
  return null;
}

/** How much there is of `measure` that does not go by with the next frame. */
export function lastingOf(measure: Measure, load: Load): number {
  if (measure === "frame") return 0;
  return measure === "waiting" ? load.context : load[measure];
}

/** Whether less waiting for the next frame would help. */
export const isOfFrame = (measure: Measure | null): boolean =>
  measure === "frame" || measure === "waiting";

/** Whether `measure` is passed for changes the terminal has not taken, not for what is new. */
function isHeldUp(measure: Measure, mounted: Load, built: Load): boolean {
  if (!isOfFrame(measure)) return false;
  const held = mounted.sent + mounted.records * RECORD_BYTES;
  return held > built.sent + built.records * RECORD_BYTES && held > mounted.context;
}

const MOUNT_LESS =
  "mount less at once: use VirtualFeed or a Virtualizer, or window long lists so only the visible rows mount";
const HELD_UP =
  "what was mounted before still waits for the terminal: mount less until it is shown, or find out what keeps the terminal from reading";

/** What a boundary that wants to try again may know of a refusal. */
export interface Refusal {
  /** How much of its boundary's content React had built, from 0 to 1, by position. */
  readonly part: number;
  /** What that content takes; empty for a boundary that does not ask for it. */
  readonly inside: Load;
  readonly measure: Measure;
  readonly shares: number;
  readonly room: ElementRoom;
}

/** An element is one too many, or has too much text, for what one app can hold. */
export class ElementLimitError extends ReactHostError {
  readonly refusal: Refusal | null;

  constructor(
    { measure, shares }: Pick<Refusal, "measure" | "shares">,
    mounted: Load,
    built: Load,
    refusal: Refusal | null = null,
  ) {
    const limit = `${limitOf(measure, shares)} ${NAMES[measure]}`;
    const advice = isHeldUp(measure, mounted, built) ? HELD_UP : MOUNT_LESS;
    super(`the element tree exceeds ${limit}; ${advice}`);
    // An error object can be printed whole.
    this.refusal = refusal;
    Object.defineProperty(this, "refusal", { enumerable: false });
  }
}
