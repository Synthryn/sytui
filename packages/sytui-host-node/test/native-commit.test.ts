import { describe, expect, it } from "vitest";

import { nativeAppliedCommit } from "../src/native-commit.ts";
import { nativeAppliedCommit as nativeSessionAppliedCommit } from "../src/native-session-witness.ts";

const fail = (message: string, artifactPath: string): Error =>
  new Error(`${message} (${artifactPath})`);
const nativeAppliedCommitParsers = [nativeAppliedCommit, nativeSessionAppliedCommit] as const;
const witness = {
  transaction: "1",
  session_generation: "1",
  scene_revision: "1",
  root_epoch: "1",
  columns: 1,
  rows: 1,
};
const maxNativeAnsiBytes = 4 * 1024 * 1024;

describe("native applied commit validation", () => {
  it("keeps commit and session-witness aliases in parity", () => {
    const aliases = [
      {
        ...witness,
        ansi_spans: [{ row: 0, column: 0, width: 1, start: 0, end: 1 }],
      },
      {
        transaction: "1",
        sessionGeneration: "1",
        sceneRevision: "1",
        rootEpoch: "1",
        columns: 1,
        rows: 1,
        ansiSpans: [{ row: 0, column: 0, width: 1, byte_start: 0, byte_end: 1 }],
      },
    ];

    for (const value of aliases) {
      const [commit, session] = nativeAppliedCommitParsers.map((parse) =>
        parse(value, "fixture", fail),
      );
      expect(session).toEqual(commit);
    }
  });

  it("preserves the viewport bounds and identical failure message", () => {
    const invalidWitness = {
      ...witness,
      columns: 2,
      ansi_spans: [{ row: 1, column: 0, width: 1, start: 0, end: 1 }],
    };

    for (const parse of nativeAppliedCommitParsers) {
      expect(() => parse(invalidWitness, "fixture", fail)).toThrowError(
        new Error("the artifact returned malformed native ANSI span fields (fixture)"),
      );
    }
  });

  it("accepts dense spans beyond a one-cell viewport", () => {
    const spanCount = 16_385;
    const ansi_spans = Array.from({ length: spanCount }, (_, start) => ({
      row: 0,
      column: 0,
      width: 1,
      start,
      end: start + 1,
    }));
    const value = { ...witness, ansi_spans };
    const [commit, session] = nativeAppliedCommitParsers.map((parse) =>
      parse(value, "fixture", fail),
    );

    expect(commit?.ansiSpans).toHaveLength(spanCount);
    expect(session).toEqual(commit);
  });

  it("accepts the inclusive ANSI byte ceiling", () => {
    const value = {
      ...witness,
      ansi_spans: [{ row: 0, column: 0, width: 1, start: 0, end: maxNativeAnsiBytes }],
    };
    const [commit, session] = nativeAppliedCommitParsers.map((parse) =>
      parse(value, "fixture", fail),
    );

    expect(commit?.ansiSpans?.[0]?.end).toBe(maxNativeAnsiBytes);
    expect(session).toEqual(commit);
  });

  it("rejects spans beyond the byte and span-count ceilings", () => {
    const overByteCeiling = {
      ...witness,
      ansi_spans: [{ row: 0, column: 0, width: 1, start: 0, end: maxNativeAnsiBytes + 1 }],
    };
    const overSpanCount: unknown[] = [];
    overSpanCount.length = maxNativeAnsiBytes + 1;
    const overSpanCountWitness = { ...witness, ansi_spans: overSpanCount };

    for (const parse of nativeAppliedCommitParsers) {
      expect(() => parse(overByteCeiling, "fixture", fail)).toThrowError(
        new Error("the artifact returned malformed native ANSI span fields (fixture)"),
      );
      expect(() => parse(overSpanCountWitness, "fixture", fail)).toThrowError(
        new Error("the artifact returned an invalid native ANSI span list (fixture)"),
      );
    }
  });
});
