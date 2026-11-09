#!/usr/bin/env node

import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { createNativeSession } from "@sytui/host-node";
import { createElement, IncrementalComponentReconciler } from "@sytui/jsx";
import { Image } from "@sytui/ui";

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
export const DENSE_COMMUNITY_TOPOLOGY = SOURCE_FIXTURE.topology;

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
    const compact = DENSE_COMMUNITY_TOPOLOGY.compact;
    const post = posts[compact.postIndex];
    if (post === undefined) throw new Error("compact fixture post is missing");
    return createElement(
      DENSE_COMMUNITY_TOPOLOGY.dense.root.kind,
      {
        className: "col bg-canvas",
        style: {
          layout: {
            height: { kind: "cells", value: DENSE_COMMUNITY_TOPOLOGY.dense.root.height },
          },
        },
      },
      [
        text(
          "header",
          fillTemplate(compact.headerTemplate, {
            community: post.community,
            postCount: posts.length,
          }),
        ),
        createElement(
          "view",
          { className: "col bg-surface" },
          [
            text(
              "score",
              fillTemplate(compact.scoreTemplate, { score: post.score, replies: post.replies }),
            ),
            text("title", post.compactTitle ?? post.title),
            ...(post.media === undefined ? [] : [imageFallback(post.media, columns)]),
            text("summary", post.compactSummary ?? post.summary),
            text("more", compact.moreLabel),
          ],
          post.id,
        ),
      ],
      DENSE_COMMUNITY_TOPOLOGY.dense.root.key,
    );
  }

  const cards = posts.map((post) => {
    const templates = DENSE_COMMUNITY_TOPOLOGY.dense.textTemplates;
    return createElement(
      "view",
      { className: "col bg-surface" },
      [
        text(`${post.id}:meta`, fillTemplate(templates.metadata, post)),
        text(`${post.id}:title`, post.title),
        ...(post.media === undefined ? [] : [imageFallback(post.media, columns)]),
        text(`${post.id}:summary`, post.summary),
        text(`${post.id}:discussion`, post.discussion),
        text(`${post.id}:replies`, fillTemplate(templates.replies, post)),
      ],
      post.id,
    );
  });

  return createElement(
    DENSE_COMMUNITY_TOPOLOGY.dense.root.kind,
    {
      className: "col bg-canvas",
      style: {
        layout: {
          height: { kind: "cells", value: DENSE_COMMUNITY_TOPOLOGY.dense.root.height },
        },
      },
    },
    [
      text("header", SOURCE_FIXTURE.feed.header),
      text("status", SOURCE_FIXTURE.feed.status),
      createElement(
        DENSE_COMMUNITY_TOPOLOGY.dense.posts.kind,
        {
          className: `col overflow-${DENSE_COMMUNITY_TOPOLOGY.dense.posts.overflow}`,
          offsetRow,
          style: {
            layout: {
              height: { kind: "cells", value: DENSE_COMMUNITY_TOPOLOGY.dense.posts.height },
            },
          },
        },
        cards,
        DENSE_COMMUNITY_TOPOLOGY.dense.posts.key,
      ),
    ],
    DENSE_COMMUNITY_TOPOLOGY.dense.root.key,
  );
}

export async function runDenseCommunityFixture({ regenerate = false } = {}) {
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
      const operationBytesHex = Buffer.from(bytes).toString("hex");
      if (!regenerate)
        assertExpectedOperation(step.expected, {
          nodes,
          operations: operationCount,
          mutationBytes: byteCount,
          mutationSha256,
          operationBytesHex,
          sourceTransaction: sourceTransaction.toString(),
        });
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
      if (step.name === "mount") {
        const media = DENSE_COMMUNITY_POSTS.find((post) => post.media !== undefined)?.media;
        if (media !== undefined) assertFrameText(applied.nativeFrame, media.fallback);
      }
      if (step.columns === DENSE_COMMUNITY_FIXTURE.compactWidth) {
        const compact = DENSE_COMMUNITY_TOPOLOGY.compact;
        const post = (step.updated ? UPDATED_POSTS : DENSE_COMMUNITY_POSTS)[compact.postIndex];
        if (post === undefined) throw new Error("compact fixture post is missing");
        assertCompactFrame(applied.nativeFrame, post, compact);
      }
      if (!regenerate) assertExpectedRustReceipt(step.expected?.rustReceipt, applied);

      phases.push({
        name: step.name,
        columns: step.columns,
        rows: DENSE_COMMUNITY_FIXTURE.rows,
        nodes,
        operations: operationCount,
        mutationBytes: byteCount,
        mutationSha256,
        operationHex: operationBytesHex,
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

function imageFallback(media, columns) {
  return Image({
    alt: media.alt,
    bounds: media.bounds,
    columns,
    cellFallback: media.fallback,
    forceCell: true,
    profile: "cell",
  });
}

function fillTemplate(source, values) {
  return source.replace(/\{([a-zA-Z]+)\}/gu, (_, key) => {
    const value = values[key];
    if (value === undefined) throw new Error(`fixture template value is missing: ${key}`);
    return String(value);
  });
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

function assertFrameText(frame, expected) {
  if (!frameLines(frame).some((line) => line.includes(expected))) {
    throw new Error(
      `Rust headless frame omitted media fallback ${expected}: ${JSON.stringify(frameLines(frame))}`,
    );
  }
}

function assertCompactFrame(frame, post, compact) {
  const lines = frameLines(frame);
  const expectedLines = [
    fillTemplate(compact.headerTemplate, {
      community: post.community,
      postCount: DENSE_COMMUNITY_POSTS.length,
    }),
    fillTemplate(compact.scoreTemplate, { score: post.score, replies: post.replies }),
    post.compactTitle ?? post.title,
    ...(post.media === undefined ? [] : [post.media.fallback]),
    post.compactSummary ?? post.summary,
    compact.moreLabel,
  ];
  for (const expected of expectedLines) {
    if (!lines.includes(expected)) {
      throw new Error(
        `20-column Rust frame clipped compact-feed content: ${expected}; rows=${JSON.stringify(lines)}`,
      );
    }
  }
}

function frameLines(frame) {
  return Array.from({ length: frame.rows }, (_, row) =>
    frame.spans
      .filter((span) => span.row === row)
      .toSorted((left, right) => left.column - right.column)
      .map(({ text: value }) => value)
      .join(""),
  );
}

function assertExpectedOperation(expected, actual) {
  if (
    expected !== undefined &&
    (expected.nodes !== actual.nodes ||
      expected.operations !== actual.operations ||
      expected.mutationBytes !== actual.mutationBytes ||
      expected.mutationSha256 !== actual.mutationSha256 ||
      expected.operationHex !== actual.operationBytesHex ||
      expected.sourceTransaction !== actual.sourceTransaction)
  ) {
    throw new Error("generated operation bytes diverge from the portable fixture reference");
  }
}

function assertExpectedRustReceipt(expected, applied) {
  if (
    expected !== undefined &&
    (expected.transaction !== applied.transaction ||
      expected.columns !== applied.columns ||
      expected.rows !== applied.rows ||
      expected.frameHash !== applied.nativeFrame.frameHash ||
      expected.geometryHash !== applied.geometry?.geometryHash)
  ) {
    throw new Error("Rust frame receipt diverges from the portable fixture reference");
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function isMain() {
  return process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
}

if (isMain()) {
  if (process.argv.includes("--write")) {
    const output = await runDenseCommunityFixture({ regenerate: true });
    const path = new URL("./dense-community-fixture.json", import.meta.url);
    const source = JSON.parse(readFileSync(path, "utf8"));
    for (const phase of output.phases) {
      const step = source.steps.find(({ name }) => name === phase.name);
      if (step === undefined) throw new Error(`fixture step is missing: ${phase.name}`);
      step.expected = {
        nodes: phase.nodes,
        operations: phase.operations,
        mutationBytes: phase.mutationBytes,
        mutationSha256: phase.mutationSha256,
        operationHex: phase.operationHex,
        rustReceipt: {
          transaction: phase.applied.transaction,
          columns: phase.applied.columns,
          rows: phase.applied.rows,
          frameHash: phase.applied.frameHash,
          geometryHash: phase.applied.geometryHash,
        },
        sourceTransaction: phase.sourceTransaction,
      };
    }
    writeFileSync(path, JSON.stringify(source, null, 2) + "\n");
  } else {
    const output = await runDenseCommunityFixture();
    process.stdout.write(JSON.stringify(output, null, 2) + "\n");
  }
}
