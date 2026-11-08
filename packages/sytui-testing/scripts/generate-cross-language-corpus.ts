import { readFileSync, writeFileSync } from "node:fs";
import { format } from "oxfmt";
import {
  ACCESSIBILITY_REVISION,
  NATIVE_WIRE_LIMITS,
  NATIVE_WIRE_PROTOCOL_REVISION,
  NATIVE_WIRE_REVISION,
  NATIVE_WIRE_SPEC_REVISION,
} from "@sytui/spec";

import { isRecord } from "../src/cross-language-bounded-json.ts";
import { defaultAuthority, validateCrossLanguageCorpus } from "../src/cross-language.ts";

const path = new URL("../../../spec/sytui/cross-language-corpus.json", import.meta.url);
const mode = process.argv[2];
if (mode !== "--write" && mode !== "--check") {
  throw new Error("usage: tsx generate-cross-language-corpus.ts --write|--check");
}
const original = readFileSync(path, "utf8");
const parsed: unknown = JSON.parse(original);
const corpus = record(parsed);
corpus.authority = defaultAuthority();
const defaults = record(corpus.defaults);
refreshMetadata(defaults);
if (!Array.isArray(corpus.fixtures)) throw new Error("corpus fixtures must be an array");
for (const fixture of corpus.fixtures) refreshMetadata(record(record(fixture).expected));
record(record(corpus.stimulusDefaults).limit).maxRecords = NATIVE_WIRE_LIMITS.maxRecords + 1;

const validation = validateCrossLanguageCorpus(corpus);
if (!validation.ok) throw new Error(JSON.stringify(validation.error));
const formatted = await format("cross-language-corpus.json", JSON.stringify(corpus, null, 2));
if (formatted.errors.length > 0) throw new Error(JSON.stringify(formatted.errors));
const generated = formatted.code;
if (mode === "--write") writeFileSync(path, generated);
else if (original !== generated) throw new Error("cross-language corpus metadata is stale");

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("expected a corpus record");
  return value;
}

function refreshMetadata(expected: Record<string, unknown>): void {
  if (expected.version !== undefined) {
    expected.version = {
      nativeWire: NATIVE_WIRE_REVISION,
      protocol: NATIVE_WIRE_PROTOCOL_REVISION,
      specRevision: NATIVE_WIRE_SPEC_REVISION,
    };
  }
  if (expected.limits !== undefined) expected.limits = { ...NATIVE_WIRE_LIMITS };
  if (expected.semanticSnapshot !== undefined) {
    record(record(expected.semanticSnapshot).spec).revision = ACCESSIBILITY_REVISION;
  }
}
