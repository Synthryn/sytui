import { describe, expect, it } from "vitest";

import { nativeAppliedCommit } from "../src/native-commit.ts";
import { nativeAppliedCommit as nativeSessionAppliedCommit } from "../src/native-session-witness.ts";

const fail = (message: string, artifactPath: string): Error =>
  new Error(`${message} (${artifactPath})`);

describe("native applied commit validation", () => {
  it("rejects ANSI spans outside the applied viewport", () => {
    expect(() =>
      nativeAppliedCommit(
        {
          transaction: "1",
          session_generation: "1",
          scene_revision: "1",
          root_epoch: "1",
          columns: 2,
          rows: 1,
          ansi_spans: [{ row: 1, column: 0, width: 1, start: 0, end: 1 }],
        },
        "fixture",
        fail,
      ),
    ).toThrow(/malformed native ANSI span fields/u);
  });

  it("accepts dense ANSI spans in native session witnesses", () => {
    const spanCount = 16_385;
    const applied = nativeSessionAppliedCommit(
      {
        transaction: "1",
        session_generation: "1",
        scene_revision: "1",
        root_epoch: "1",
        columns: 1,
        rows: spanCount,
        ansi_spans: Array.from({ length: spanCount }, (_, row) => ({
          row,
          column: 0,
          width: 1,
          start: row,
          end: row + 1,
        })),
      },
      "fixture",
      fail,
    );

    expect(applied?.ansiSpans).toHaveLength(spanCount);
  });

  it("rejects ANSI spans outside the native session viewport", () => {
    expect(() =>
      nativeSessionAppliedCommit(
        {
          transaction: "1",
          session_generation: "1",
          scene_revision: "1",
          root_epoch: "1",
          columns: 2,
          rows: 1,
          ansi_spans: [{ row: 1, column: 0, width: 1, start: 0, end: 1 }],
        },
        "fixture",
        fail,
      ),
    ).toThrow(/malformed native ANSI span fields/u);
  });
});
