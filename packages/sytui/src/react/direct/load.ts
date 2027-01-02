import { Buffer } from "node:buffer";
import {
  ELEMENT_RESERVES,
  MAX_ELEMENTS,
  MAX_FRAME_BYTES,
  MAX_TEXT_BYTES,
  MAX_WAITING_BYTES,
  ReactHostError,
} from "../host-props.ts";
import type { DirectInstance } from "./contract.ts";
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
const STYLE_BYTES = 320;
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

/** What elements take of the limits of an app: as long as they are mounted, and of the next frame. */
export class Load {
  elements = 0;
  /** Bytes of text, as often as the accessible tree repeats it. */
  text = 0;
  context = 0;
  /** Of the next frame: its mutations, and their encoded bytes. */
  records = 0;
  sent = 0;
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
          this.sent += bytes * CLASS_CHARACTER_BYTES;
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
      this.records += 1;
      this.sent += INSERT_BYTES;
    }
    this.records += records;
    this.sent += own + strings + CREATED_BYTES + (records - CREATED_RECORDS) * PROPERTY_BYTES;
  }

  /** The frame left. */
  sentFrame(): void {
    this.records = 0;
    this.sent = 0;
    this.#classes.clear();
  }
}

/** What the engine holds for a commit with all of this in it. */
export function waitingBytes(mounted: Load, built: Load): number {
  const records = mounted.records + built.records;
  return mounted.context + built.context + records * RECORD_BYTES + mounted.sent + built.sent;
}

/** What passes its limit when `mounted` and `built` come together inside `boundaries`, or null. */
export function excess(mounted: Load, built: Load, boundaries: number): string | null {
  const share = 1 - boundaries / ELEMENT_RESERVES;
  const elements = Math.floor(MAX_ELEMENTS * share);
  if (mounted.elements + built.elements > elements) return `${elements} elements`;
  const text = MAX_TEXT_BYTES * share;
  if (mounted.text + built.text > text) return `${Math.floor(text)} bytes of text`;
  const sent = mounted.sent + built.sent;
  const frame = (MAX_FRAME_BYTES - FRAME_SLACK) * share;
  if (sent > frame) return `${Math.floor(frame)} bytes of new content in one frame`;
  const room = (MAX_WAITING_BYTES - WAITING_SLACK) * share;
  return waitingBytes(mounted, built) > room
    ? `${Math.floor(room)} bytes waiting for the engine`
    : null;
}

/** An element is one too many, or has too much text, for what one app can hold. */
export class ElementLimitError extends ReactHostError {
  /** How much of its error boundary's content React had built, from 0 to 1, by position. */
  readonly part: number;

  constructor(limit: string, part = 0) {
    super(
      `the element tree exceeds ${limit}; mount less at once: use VirtualFeed or a Virtualizer, or window long lists so only the visible rows mount`,
    );
    this.part = part;
  }
}
