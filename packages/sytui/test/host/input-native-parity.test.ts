import { describe, expect, it } from "vitest";

import { createNativeSession, InputParser, type InputParserEvent } from "../../src/host/index.ts";

const ESC = String.fromCharCode(0x1b);
const encoder = new TextEncoder();

/** Byte corpus shared with `crates/sytui-native-session/src/lib/tests/input_stream_corpus.rs`. */
const corpus: readonly string[] = [
  "a",
  "é",
  "\r",
  "\t",
  "\x7f",
  "\x03",
  `${ESC}[A`,
  `${ESC}[1;5C`,
  `${ESC}[3~`,
  `${ESC}OP`,
  `${ESC}[Z`,
  `${ESC}x`,
  `${ESC}[97;5u`,
  `${ESC}[13;2u`,
  `${ESC}[1;3A`,
  `${ESC}[<0;2;3M`,
  `${ESC}[<0;2;3m`,
  `${ESC}[<2;10;11M`,
  `${ESC}[<64;5;5M`,
  `${ESC}[<35;4;4M`,
  `${ESC}[I`,
  `${ESC}[O`,
  `${ESC}[200~hi${ESC}[201~`,
  `${ESC}[<0;2;3M${ESC}[<0;2;3m`,
];

function project(event: InputParserEvent): Readonly<Record<string, unknown>> {
  if (event.type === "key") {
    return { type: "key", key: event.key, modifiers: [...event.modifiers] };
  }
  if (event.type === "text" || event.type === "paste") {
    return { type: event.type, text: event.text };
  }
  if (event.type === "mouse") {
    return {
      type: "mouse",
      action: event.action,
      button: event.button,
      column: event.column,
      row: event.row,
      delta: event.delta,
      modifiers: [...event.modifiers],
    };
  }
  if (event.type === "focus") return { type: "focus", focused: event.focused };
  return { type: event.type };
}

/** The TypeScript parser names named keys in lower case; the native parser uses DOM key names. */
const NATIVE_KEY_NAMES: Readonly<Record<string, string>> = {
  enter: "Enter",
  tab: "Tab",
  backspace: "Backspace",
  up: "ArrowUp",
  right: "ArrowRight",
  delete: "Delete",
  f1: "F1",
  previous: "Previous",
};

function tsEvents(bytes: string): readonly Readonly<Record<string, unknown>>[] {
  return new InputParser()
    .feed(encoder.encode(bytes))
    .events.map(project)
    .map((event) =>
      typeof event.key === "string"
        ? { ...event, key: NATIVE_KEY_NAMES[event.key] ?? event.key }
        : event,
    );
}

async function nativeEvents(bytes: string): Promise<readonly Readonly<Record<string, unknown>>[]> {
  const session = createNativeSession({ headless: true });
  try {
    const admission = session.feedInputWithAdmission?.(encoder.encode(bytes));
    if (admission === undefined) throw new Error("native admission is unavailable");
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if ((session.pendingReadyInputEvents?.() ?? 0) >= admission.count) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const records = session.drainInputEventsWithProvenance?.(admission.count).events ?? [];
    return records.map((record) => project(record.event));
  } finally {
    session.dispose();
  }
}

describe("native input decoding over caller-fed bytes", () => {
  it.each(corpus)("decodes %j like the TypeScript parser", async (bytes) => {
    expect(await nativeEvents(bytes)).toEqual(tsEvents(bytes));
  });
});
