import { describe, expect, it } from "vitest";
import { withSubmissionTransaction } from "../src/direct-overlay-followup.ts";
import {
  SLICE_PROTOCOL_REVISION,
  decodeSliceMutationCommit,
  encodeSliceMutationCommit,
} from "../src/jsx/index.ts";
import type { NativeFacadePendingCommit } from "../src/native-facade-commit.ts";

function commitTransaction(bytes: Uint8Array): bigint {
  for (const operation of decodeSliceMutationCommit(bytes).operations) {
    if (operation.kind === "commit") return operation.transaction;
  }
  throw new Error("batch has no commit operation");
}

describe("overlay follow-up transaction", () => {
  it("is allocated when the follow-up is submitted, after any commit of the same scene sent meanwhile", () => {
    let last = 0n;
    const emptyCommit = (): Uint8Array => {
      last += 1n;
      return encodeSliceMutationCommit({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [{ kind: "commit", transaction: last }],
      });
    };
    const followup: NativeFacadePendingCommit = {
      bytes: emptyCommit(),
      context: {
        sessionGeneration: "1",
        sceneRevision: "121",
        rootEpoch: "121",
        columns: 80,
        rows: 24,
      },
    };
    // A reconcile of the same scene commits first and takes the next transaction.
    const meanwhile = emptyCommit();

    const submitted = withSubmissionTransaction(followup, emptyCommit);

    expect(commitTransaction(submitted.bytes)).toBeGreaterThan(commitTransaction(meanwhile));
    expect(submitted.context).toBe(followup.context);
  });
});
