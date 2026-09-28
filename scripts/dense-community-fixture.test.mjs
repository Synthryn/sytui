import assert from "node:assert/strict";
import test from "node:test";

import { DENSE_COMMUNITY_FIXTURE, runDenseCommunityFixture } from "./dense-community-fixture.mjs";

test("dense community fixture stays bounded and commits exact work through Rust headless", async () => {
  const output = await runDenseCommunityFixture();

  assert.equal(output.fixture.authority, "Rust headless NativeSession");
  assert.equal(output.fixture.postCount, 8);
  assert.deepEqual(
    output.phases.map(({ name, columns, nodes }) => ({ name, columns, nodes })),
    [
      { name: "mount", columns: 80, nodes: 44 },
      { name: "update", columns: 80, nodes: 44 },
      { name: "scroll", columns: 80, nodes: 44 },
      { name: "resize-20", columns: 20, nodes: 7 },
      { name: "resize-40", columns: 40, nodes: 44 },
      { name: "resize-80", columns: 80, nodes: 44 },
      { name: "resize-120", columns: 120, nodes: 44 },
    ],
  );
  assert.deepEqual(
    output.phases.map(({ mutationBytes, mutationSha256, operations, sourceTransaction }) => ({
      mutationBytes,
      mutationSha256,
      operations,
      sourceTransaction,
    })),
    [
      {
        mutationBytes: 7_152,
        mutationSha256: "e355721c2d893e7c7ebbd66b67cf3672604433eb0e0dc2cc3ec20e2a0d40fa56",
        operations: 135,
        sourceTransaction: "1",
      },
      {
        mutationBytes: 121,
        mutationSha256: "fac9e22951f41c8adc16f58ad6b8908e7d5e18dba5e9adbdba0097c51e10e813",
        operations: 3,
        sourceTransaction: "2",
      },
      {
        mutationBytes: 66,
        mutationSha256: "93a5cde84981a7bc89c81c842af863622babe0276fbff50bac0706b8123dca0f",
        operations: 2,
        sourceTransaction: "3",
      },
      {
        mutationBytes: 875,
        mutationSha256: "6e7fdb35170a7ceead78cd869d1bff1d1f00496f24b883355c67e08b1cc194fa",
        operations: 19,
        sourceTransaction: "4",
      },
      {
        mutationBytes: 6_953,
        mutationSha256: "9f29365157f9cb244fa2f8f17d212477dbe7d6f6dece60675d7eaf595216e460",
        operations: 131,
        sourceTransaction: "5",
      },
      {
        mutationBytes: 19,
        mutationSha256: "6a766da95b7b3e8b7e76dc709571c3146a66e577549a85dd001efde80a6292ac",
        operations: 1,
        sourceTransaction: "6",
      },
      {
        mutationBytes: 19,
        mutationSha256: "f1281e838b733b1a138613e510b6287277006498e753cd3c2372c2bcb281d133",
        operations: 1,
        sourceTransaction: "7",
      },
    ],
  );
  assert.deepEqual(
    output.phases.map(({ acknowledgement, applied }) => ({
      accepted: acknowledgement.accepted,
      transaction: acknowledgement.transaction,
      appliedTransaction: applied.transaction,
    })),
    Array.from({ length: DENSE_COMMUNITY_FIXTURE.bounds.maxCommits }, (_, index) => ({
      accepted: true,
      transaction: String(index + 1),
      appliedTransaction: String(index + 1),
    })),
  );
  assert.deepEqual(
    output.phases.filter(({ resize }) => resize !== null).map(({ columns }) => columns),
    [...DENSE_COMMUNITY_FIXTURE.widths],
  );
  assert.ok(output.totals.nodes <= DENSE_COMMUNITY_FIXTURE.bounds.maxTotalNodes);
  assert.ok(output.totals.mutationBytes <= DENSE_COMMUNITY_FIXTURE.bounds.maxTotalMutationBytes);
  assert.deepEqual(
    {
      commits: output.totals.commits,
      nodes: output.totals.nodes,
      mutationBytes: output.totals.mutationBytes,
    },
    { commits: 7, nodes: 271, mutationBytes: 15_205 },
  );
  assert.ok(
    BigInt(output.totals.elapsedNs) <=
      BigInt(DENSE_COMMUNITY_FIXTURE.bounds.maxDurationMs) * 1_000_000n,
  );
  assert.match(output.timingScope.languageLocalAuthoringAndEncoding, /denseCommunityFeed/u);
  assert.match(output.timingScope.rustCommitAdmission, /Rust headless NativeSession/u);
});
