import assert from "node:assert/strict";
import test from "node:test";

import {
  DENSE_COMMUNITY_FIXTURE,
  DENSE_COMMUNITY_POSTS,
  DENSE_COMMUNITY_STEPS,
  DENSE_COMMUNITY_TOPOLOGY,
  runDenseCommunityFixture,
} from "./dense-community-fixture.mjs";

void test("portable community fixture matches exact Rust bytes and applied receipts", async () => {
  const output = await runDenseCommunityFixture();
  const { dense, compact } = DENSE_COMMUNITY_TOPOLOGY;

  assert.equal(output.fixture.authority, "Rust headless NativeSession");
  assert.equal(DENSE_COMMUNITY_POSTS.length, 8);
  assert.equal(DENSE_COMMUNITY_POSTS.filter((post) => post.media !== undefined).length, 3);
  assert.deepEqual(dense.card.children, [
    "metadata",
    "title",
    "media?",
    "summary",
    "discussion",
    "replies",
  ]);
  assert.deepEqual(compact.children, [
    "header",
    "score",
    "compactTitle",
    "mediaFallback?",
    "compactSummary",
    "more",
  ]);
  assert.equal(compact.scrollArea, false);
  assert.ok(
    DENSE_COMMUNITY_STEPS.every(
      ({ expected }) => expected.operationHex.length === expected.mutationBytes * 2,
    ),
  );

  assert.deepEqual(
    output.phases.map((phase) => ({
      name: phase.name,
      columns: phase.columns,
      nodes: phase.nodes,
      operations: phase.operations,
      mutationBytes: phase.mutationBytes,
      mutationSha256: phase.mutationSha256,
      sourceTransaction: phase.sourceTransaction,
      acknowledged: phase.acknowledgement.accepted,
      acknowledgedTransaction: phase.acknowledgement.transaction,
      appliedTransaction: phase.applied.transaction,
      frameHash: phase.applied.frameHash,
      geometryHash: phase.applied.geometryHash,
    })),
    DENSE_COMMUNITY_STEPS.map(({ name, columns, expected }) => ({
      name,
      columns,
      nodes: expected.nodes,
      operations: expected.operations,
      mutationBytes: expected.mutationBytes,
      mutationSha256: expected.mutationSha256,
      sourceTransaction: expected.sourceTransaction,
      acknowledged: true,
      acknowledgedTransaction: expected.rustReceipt.transaction,
      appliedTransaction: expected.rustReceipt.transaction,
      frameHash: expected.rustReceipt.frameHash,
      geometryHash: expected.rustReceipt.geometryHash,
    })),
  );
  assert.deepEqual(
    output.phases.filter(({ resize }) => resize !== null).map(({ columns }) => columns),
    [...DENSE_COMMUNITY_FIXTURE.widths],
  );
  assert.deepEqual(
    {
      commits: output.totals.commits,
      nodes: output.totals.nodes,
      mutationBytes: output.totals.mutationBytes,
    },
    { commits: DENSE_COMMUNITY_FIXTURE.bounds.maxCommits, nodes: 357, mutationBytes: 22_319 },
  );
  assert.ok(
    BigInt(output.totals.elapsedNs) <=
      BigInt(DENSE_COMMUNITY_FIXTURE.bounds.maxDurationMs) * 1_000_000n,
  );
  assert.match(output.timingScope.languageLocalAuthoringAndEncoding, /denseCommunityFeed/u);
  assert.match(output.timingScope.rustCommitAdmission, /Rust headless NativeSession/u);
});
