#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { createNativeSession } from "@sytui/host-node";
import { createElement, IncrementalComponentReconciler } from "@sytui/jsx";

const SOURCE_FIXTURE = deepFreeze(
  JSON.parse(readFileSync(new URL("./dense-community-fixture.json", import.meta.url), "utf8")),
);
export const DENSE_COMMUNITY_FIXTURE = Object.freeze({
  id: SOURCE_FIXTURE.id,
  revision: SOURCE_FIXTURE.revision,
  schema: SOURCE_FIXTURE.schema,
  widths: SOURCE_FIXTURE.viewports.widths,
  rows: SOURCE_FIXTURE.viewports.rows,
  compactWidth: SOURCE_FIXTURE.viewports.compactWidth,
  bounds: SOURCE_FIXTURE.bounds,
});
export const DENSE_COMMUNITY_POSTS = SOURCE_FIXTURE.posts;
export const DENSE_COMMUNITY_STEPS = SOURCE_FIXTURE.steps;

const UPDATED_POSTS = DENSE_COMMUNITY_POSTS.map((post) =>
  post.id === SOURCE_FIXTURE.update.postId
    ? { ...post, score: SOURCE_FIXTURE.update.score, replies: SOURCE_FIXTURE.update.replies }
    : post,
);

export function denseCommunityFeed({ columns, offsetRow = 0, updated = false }) {
  if (!Number.isSafeInteger(columns) || columns < DENSE_COMMUNITY_FIXTURE.compactWidth) {
    throw new RangeError("fixture columns must be a safe integer at least 20");
  }
  if (!Number.isSafeInteger(offsetRow) || offsetRow < 0) {
    throw new RangeError("fixture scroll offset must be a non-negative safe integer");
  }

  const posts = updated ? UPDATED_POSTS : DENSE_COMMUNITY_POSTS;
  if (columns <= DENSE_COMMUNITY_FIXTURE.compactWidth) {
    const post = posts[0];
    return createElement(
      "view",
      {
        className: "col bg-canvas",
        style: { layout: { height: { kind: "cells", value: DENSE_COMMUNITY_FIXTURE.rows } } },
      },
      [
        text("header", SOURCE_FIXTURE.compact.header),
        createElement(
          "view",
          { className: "col bg-surface" },
          [
            text("score", `+${post.score} up | ${post.replies} replies`),
            text("title", SOURCE_FIXTURE.compact.title),
            text("summary", SOURCE_FIXTURE.compact.summary),
            text("more", SOURCE_FIXTURE.compact.more),
          ],
          "compact-card",
        ),
      ],
      "root",
    );
  }

  const cards = posts.map((post) =>
    createElement(
      "view",
      { className: "col bg-surface" },
      [
        text(`${post.id}:meta`, `r/${post.community}  ${post.score} pts  ${post.age}`),
        text(`${post.id}:title`, post.title),
        text(`${post.id}:summary`, post.summary),
        text(`${post.id}:replies`, `${post.replies} replies | save | share`),
      ],
      post.id,
    ),
  );

  return createElement(
    "view",
    {
      className: "col bg-canvas",
      style: { layout: { height: { kind: "cells", value: DENSE_COMMUNITY_FIXTURE.rows } } },
    },
    [
      text("header", SOURCE_FIXTURE.feed.header),
      text("status", SOURCE_FIXTURE.feed.status),
      createElement(
        "scroll-area",
        {
          className: "col overflow-scroll",
          offsetRow,
          style: { layout: { height: { kind: "cells", value: 21 } } },
        },
        cards,
        "posts",
      ),
    ],
    "root",
  );
}

export async function runDenseCommunityFixture() {
  const startedAt = process.hrtime.bigint();
  const session = createNativeSession({ headless: true });
  const reconciler = new IncrementalComponentReconciler({ styleRuntime: "rust", session: 1n });

  let totalNodes = 0;
  let totalBytes = 0;
  const phases = [];
  let setupResize;
  let setupResizeNs;
  try {
    if (session.headless !== true) {
      throw new Error("Rust authority did not create a headless session");
    }
    const setupStartedAt = process.hrtime.bigint();
    setupResize = session.resize(80, DENSE_COMMUNITY_FIXTURE.rows);
    if (setupResize.columns !== 80 || setupResize.rows !== DENSE_COMMUNITY_FIXTURE.rows) {
      throw new Error("Rust headless authority rejected the initial 80-column viewport");
    }
    session.drainEvents(16);
    setupResizeNs = process.hrtime.bigint() - setupStartedAt;

    for (const step of DENSE_COMMUNITY_STEPS) {
      const resizeStartedAt = process.hrtime.bigint();
      const resize = step.resize
        ? session.resize(step.columns, DENSE_COMMUNITY_FIXTURE.rows)
        : null;
      if (
        resize !== null &&
        (resize.columns !== step.columns || resize.rows !== DENSE_COMMUNITY_FIXTURE.rows)
      ) {
        throw new Error(`Rust headless authority rejected the ${step.columns}-column resize`);
      }
      const resizeNs = process.hrtime.bigint() - resizeStartedAt;

      const authoringStartedAt = process.hrtime.bigint();
      const tree = denseCommunityFeed(step);
      const result = reconciler.reconcile(tree);
      const authoringAndEncodingNs = process.hrtime.bigint() - authoringStartedAt;
      const nodes = countNodes(tree);
      if (nodes > DENSE_COMMUNITY_FIXTURE.bounds.maxNodesPerScene) {
        throw new Error(`${step.name} exceeds the fixture node bound`);
      }
      totalNodes += nodes;
      const bytes = result.encoded;
      const operationCount = result.batch.operations.length;
      const byteCount = bytes.byteLength;
      if (operationCount > DENSE_COMMUNITY_FIXTURE.bounds.maxOperationsPerCommit) {
        throw new Error(`${step.name} exceeds the fixture operation bound`);
      }
      if (byteCount > DENSE_COMMUNITY_FIXTURE.bounds.maxMutationBytesPerCommit) {
        throw new Error(`${step.name} exceeds the fixture mutation byte bound`);
      }
      totalBytes += byteCount;
      if (
        phases.length + 1 > DENSE_COMMUNITY_FIXTURE.bounds.maxCommits ||
        totalNodes > DENSE_COMMUNITY_FIXTURE.bounds.maxTotalNodes ||
        totalBytes > DENSE_COMMUNITY_FIXTURE.bounds.maxTotalMutationBytes
      ) {
        throw new Error("dense community fixture exceeded a total workload bound");
      }

      const sourceTransaction = result.batch.operations.at(-1)?.transaction;
      if (typeof sourceTransaction !== "bigint") {
        throw new Error(`${step.name} did not emit a committed mutation batch`);
      }
      const mutationSha256 = sha256(bytes);
      const admissionStartedAt = process.hrtime.bigint();
      const acknowledgement = session.commit(bytes);
      const rustAdmissionNs = process.hrtime.bigint() - admissionStartedAt;
      if (
        !acknowledgement.accepted ||
        acknowledgement.transaction !== sourceTransaction.toString()
      ) {
        throw new Error(`${step.name} mutation receipt diverges from the Rust acknowledgement`);
      }

      const completionStartedAt = process.hrtime.bigint();
      if (!session.waitForCommit?.(acknowledgement.transaction)) {
        throw new Error(`${step.name} Rust commit was not published`);
      }
      const events = session.drainEvents(16);
      const applied = session.lastAppliedCommit?.();
      if (
        applied === null ||
        applied === undefined ||
        applied.transaction !== acknowledgement.transaction ||
        applied.columns !== step.columns ||
        applied.rows !== DENSE_COMMUNITY_FIXTURE.rows ||
        applied.nativeFrame?.columns !== step.columns ||
        applied.nativeFrame.rows !== DENSE_COMMUNITY_FIXTURE.rows
      ) {
        throw new Error(
          `${step.name} lacks a matching Rust headless frame receipt: ${JSON.stringify({
            transaction: applied?.transaction,
            columns: applied?.columns,
            rows: applied?.rows,
            frame:
              applied?.nativeFrame === undefined
                ? null
                : {
                    columns: applied.nativeFrame.columns,
                    rows: applied.nativeFrame.rows,
                  },
          })}`,
        );
      }
      const rustCompletionAndReceiptNs = process.hrtime.bigint() - completionStartedAt;

      if (step.name === "scroll") assertScrollReceipt(result, applied, step.offsetRow);
      if (step.columns === DENSE_COMMUNITY_FIXTURE.compactWidth)
        assertCompactFrame(applied.nativeFrame);

      phases.push({
        name: step.name,
        columns: step.columns,
        rows: DENSE_COMMUNITY_FIXTURE.rows,
        nodes,
        operations: operationCount,
        mutationBytes: byteCount,
        mutationSha256,
        sourceTransaction: sourceTransaction.toString(),
        acknowledgement,
        applied: {
          transaction: applied.transaction,
          columns: applied.columns,
          rows: applied.rows,
          frameHash: applied.nativeFrame.frameHash,
          geometryHash: applied.geometry?.geometryHash ?? null,
        },
        resize,
        eventCount: Array.isArray(events) ? events.length : null,
        timingNs: {
          languageLocalAuthoringAndEncoding: authoringAndEncodingNs.toString(),
          rustCommitAdmission: rustAdmissionNs.toString(),
          rustCommitCompletionAndReceipt: rustCompletionAndReceiptNs.toString(),
          resize: resizeNs.toString(),
        },
      });

      if (
        process.hrtime.bigint() - startedAt >
        BigInt(DENSE_COMMUNITY_FIXTURE.bounds.maxDurationMs) * 1_000_000n
      ) {
        throw new Error("dense community fixture exceeded its elapsed-time bound");
      }
    }
  } finally {
    try {
      reconciler.dispose();
    } finally {
      session.dispose();
    }
  }

  return {
    schema: DENSE_COMMUNITY_FIXTURE.schema,
    fixture: {
      id: DENSE_COMMUNITY_FIXTURE.id,
      revision: DENSE_COMMUNITY_FIXTURE.revision,
      postCount: DENSE_COMMUNITY_POSTS.length,
      bounds: DENSE_COMMUNITY_FIXTURE.bounds,
      authority: "Rust headless NativeSession",
    },
    timingScope: {
      languageLocalAuthoringAndEncoding:
        "Run denseCommunityFeed() and encode its batch; excludes Rust work.",
      rustCommitAdmission: "Pass exact operation bytes to the Rust headless NativeSession.",
      rustCommitCompletionAndReceipt:
        "Wait for the applied Rust frame and read its committed receipt.",
    },
    setup: {
      columns: setupResize.columns,
      rows: setupResize.rows,
      resizeSequence: setupResize.sequence,
      resizeNs: setupResizeNs.toString(),
    },
    totals: {
      commits: phases.length,
      nodes: totalNodes,
      mutationBytes: totalBytes,
      elapsedNs: (process.hrtime.bigint() - startedAt).toString(),
    },
    phases,
  };
}

function text(key, value, className = "fg-text") {
  return createElement("text", { className, text: value }, undefined, key);
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function countNodes(root) {
  let count = 0;
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop();
    count += 1;
    if (count > DENSE_COMMUNITY_FIXTURE.bounds.maxNodesPerScene) return count;
    pending.push(...node.children);
  }
  return count;
}

function assertScrollReceipt(result, applied, expectedRows) {
  const handle = result.handles.get("root/key:posts");
  const placements = applied.geometry?.placements ?? [];
  const placement = placements.find(({ node }) => node === handle?.node.toString());
  if (
    handle === undefined ||
    placement === undefined ||
    placement.scrollOffset.rows !== expectedRows ||
    placement.scrollExtent.height <= placement.contentRect.height
  ) {
    throw new Error(
      `Rust headless receipt did not apply the requested scroll offset: ${JSON.stringify({
        handle: handle?.node.toString() ?? null,
        placement:
          placement === undefined
            ? null
            : {
                scrollOffset: placement.scrollOffset,
                scrollExtent: placement.scrollExtent,
                contentRect: placement.contentRect,
              },
        placementCount: placements.length,
      })}`,
    );
  }
}

function assertCompactFrame(frame) {
  const lines = Array.from({ length: frame.rows }, (_, row) =>
    frame.spans
      .filter((span) => span.row === row)
      .toSorted((left, right) => left.column - right.column)
      .map(({ text: value }) => value)
      .join(""),
  );
  for (const expected of [
    "r/terminal | 8 posts",
    "+143 up | 32 replies",
    "Rust keeps state",
    "Small diffs win.",
    "More posts >",
  ]) {
    if (!lines.includes(expected)) {
      throw new Error(
        `20-column Rust frame clipped compact-feed content: ${expected}; rows=${JSON.stringify(lines)}`,
      );
    }
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function isMain() {
  return process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
}

if (isMain()) {
  const output = await runDenseCommunityFixture();
  process.stdout.write(JSON.stringify(output, null, 2) + "\n");
}
