import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseJsonStrict, serializeCanonicalJson, type JsonValue } from "../src/json.ts";
import { sha256Text } from "../src/manifest.ts";

const manifestUrl = new URL("../../../spec/sytui/native-slice-manifest.json", import.meta.url);

type JsonObject = Readonly<{ readonly [key: string]: JsonValue }>;

function isJsonObject(value: JsonValue): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readManifest(): JsonObject {
  const parsed = parseJsonStrict(readFileSync(manifestUrl, "utf8"));
  if (!parsed.ok) throw new Error(`native slice manifest is invalid JSON: ${parsed.error.code}`);
  const value = parsed.value;
  if (!isJsonObject(value)) throw new Error("native slice manifest must be an object");
  return value;
}

describe("native slice manifest", () => {
  it("pins the protocol revision, tags, limits, vectors, and digest", () => {
    const manifest = readManifest();
    const { manifestDigest, ...payload } = manifest;

    expect(manifest.contractId).toBe("sytui.native.slice");
    expect(manifest.revision).toBe("0.1");
    expect(manifest.specRevision).toBe("0.8");
    expect(manifest.protocolRevision).toEqual({ major: 0, minor: 1 });
    expect(manifest.hashAlgorithm).toBe("sha256");
    expect(manifest.mutationMagic).toBe("5359544d");
    expect(manifest.eventMagic).toBe("53595445");
    expect(manifest.mutationTags).toEqual({
      createRoot: 1,
      createView: 2,
      createText: 3,
      setText: 4,
      append: 5,
      callbackToken: 6,
      commit: 7,
      remove: 8,
      delete: 9,
      insertBefore: 10,
      setProperty: 11,
      removeProperty: 12,
      setStyle: 13,
      removeStyle: 14,
      insertText: 15,
      deleteText: 16,
    });
    expect(manifest.eventTags).toEqual({
      key: 1,
      pointer: 2,
      resize: 3,
      focus: 4,
      command: 5,
      diagnostic: 6,
      lifecycle: 7,
    });
    expect(manifest.limits).toEqual({
      maxBatchBytes: 1_048_576,
      maxRecords: 4_096,
      maxTextBytes: 65_536,
      maxEventBytes: 262_144,
      maxDiagnosticBytes: 16_384,
      maxPendingCommits: 256,
    });
    expect(manifestDigest).toBe("8751681cfbd07190a659426a880f5fc7c3094357804525837fdba821e4f87ef7");
    expect(sha256Text(serializeCanonicalJson(payload))).toBe(manifestDigest);
    expect(manifest.vectors).toEqual([
      { id: "mutation-commit", hex: "5359544d000001000100070100000000000000" },
      { id: "event-resize", hex: "5359544500000100010003010000000000000050001800" },
    ]);
    expect(manifest.fuzzSeeds).toEqual([
      "mutation-commit",
      "event-resize",
      "operation-sequence-0",
      "wake-close-0",
    ]);
  });
});
