import { serializeCanonicalJson, sha256Text, type JsonValue } from "@sytui/spec";
import {
  invalid,
  readinessCounters,
  record,
  requiredCount,
  requiredDigest,
  requiredString,
  workerPhases,
  workerStreamCommitJson,
  WORKER_COUNTER_KEYS,
  WORKER_TOTAL_KEYS,
  type HelperRecord,
  NATIVE_WORKER_COMPLETION_SCHEMA,
  type NativeWorkerEvidenceIdentity,
  type NativeWorkerPhase,
  type NativeWorkerReadinessCounters,
  type NativeWorkerPhases,
} from "./benchmarks-native-worker.ts";

function validateWorkerSummary(
  summary: HelperRecord,
  commits: readonly Readonly<{
    readonly counters: NativeWorkerReadinessCounters;
    readonly workerPhases: NativeWorkerPhases;
  }>[],
): void {
  if (summary.commitCount !== commits.length)
    return invalid("worker evidence commit count is inconsistent");
  const summaryTotals = record(summary.totals, "worker evidence totals");
  for (const key of WORKER_TOTAL_KEYS) {
    const total = commits.reduce((sum, commit) => sum + commit.workerPhases[key], 0);
    if (requiredCount(summaryTotals[key], `worker summary ${key}`) !== total) {
      return invalid(`worker summary ${key} is inconsistent`);
    }
  }
  const summaryCounters = readinessCounters(summary.counters);
  for (const key of WORKER_COUNTER_KEYS) {
    const total = commits.reduce((sum, commit) => sum + commit.counters[key], 0);
    if (summaryCounters[key] !== total) return invalid(`worker summary ${key} is inconsistent`);
  }
  const dominantCandidates: readonly [NativeWorkerPhase, number][] = [
    [
      "accepted-mutation",
      requiredCount(summaryTotals.acceptedMutationMicros, "worker summary accepted mutation"),
    ],
    ["style-layout", requiredCount(summaryTotals.styleLayoutMicros, "worker summary style layout")],
    [
      "composition-damage-output",
      requiredCount(
        summaryTotals.compositionDamageOutputMicros,
        "worker summary composition damage output",
      ),
    ],
    [
      "queue-publication",
      requiredCount(summaryTotals.queuePublicationMicros, "worker summary queue publication"),
    ],
    [
      "ready-signaling",
      requiredCount(summaryTotals.readySignalingMicros, "worker summary ready signaling"),
    ],
  ];
  const dominant = dominantCandidates.reduce((current, candidate) =>
    candidate[1] > current[1] ? candidate : current,
  );
  if (
    summary.dominantSubphase !== dominant[0] ||
    requiredCount(summary.dominantMicros, "worker summary dominant micros") !== dominant[1]
  ) {
    return invalid("worker summary dominant phase is inconsistent");
  }
}

function validateNativeWorkerDocument(value: unknown): NativeWorkerEvidenceIdentity {
  const document = record(value, "worker evidence");
  if (document.schema !== NATIVE_WORKER_COMPLETION_SCHEMA) {
    return invalid("native worker evidence schema is invalid");
  }
  if (document.campaignOverheadMicros !== undefined) {
    requiredCount(document.campaignOverheadMicros, "worker campaign overhead");
  }
  const artifactHash = requiredDigest(document.artifactHash, "worker artifact hash");
  const buildDigest = requiredDigest(document.buildDigest, "worker build digest");
  if (!Array.isArray(document.commits) || document.commits.length === 0) {
    return invalid("native worker evidence commits are missing");
  }
  const commits = document.commits.map((entryValue) => {
    const commit = record(entryValue, "worker evidence commit");
    const phases = workerPhases(commit.workerPhases);
    const counters = readinessCounters(commit.counters);
    const hashes = record(commit.hashes, "worker evidence hashes");
    const commitArtifact = requiredDigest(
      hashes.artifactHash,
      "worker evidence commit artifact hash",
    );
    if (commitArtifact !== artifactHash) return invalid("native worker evidence artifact changed");
    const fingerprint = requiredDigest(commit.fingerprint, "worker evidence fingerprint");
    const transaction = requiredString(commit.transaction, "worker evidence transaction");
    const nodeCount = requiredCount(commit.nodeCount, "worker evidence node count");
    const geometryHash = requiredString(hashes.geometryHash, "worker geometry hash");
    const frameHash = hashes.frameHash;
    if (frameHash !== null && typeof frameHash !== "string") {
      return invalid("worker frame hash is invalid");
    }
    const semanticHash = requiredDigest(hashes.semanticHash, "worker semantic hash");
    const expectedSemanticHash = sha256Text(
      serializeCanonicalJson({ frameHash, geometryHash, nodeCount, transaction }),
    );
    if (semanticHash !== expectedSemanticHash)
      return invalid("worker semantic hash is inconsistent");
    const expectedFingerprint = sha256Text(
      serializeCanonicalJson({
        counters: {
          drainBatchCount: counters.drainBatchCount,
          drainDecodeCount: counters.drainDecodeCount,
          drainEventCount: counters.drainEventCount,
          firstReadyEdgeCount: counters.firstReadyEdgeCount,
          workerReadyPublicationCount: counters.workerReadyPublicationCount,
        },
        frameHash,
        geometryHash,
        nodeCount,
        transaction,
      }),
    );
    if (fingerprint !== expectedFingerprint) return invalid("worker fingerprint is inconsistent");
    return Object.freeze({
      counters,
      fingerprint,
      hashes: Object.freeze({
        artifactHash: commitArtifact,
        frameHash,
        geometryHash,
        semanticHash,
      }),
      nodeCount,
      transaction,
      workerPhases: phases,
    });
  });
  const summary = record(document.summary, "worker evidence summary");
  validateWorkerSummary(summary, commits);
  const summaryFingerprint = requiredDigest(summary.fingerprint, "worker summary fingerprint");
  const computedFingerprint = sha256Text(
    serializeCanonicalJson(commits.map((commit) => commit.fingerprint)),
  );
  if (summaryFingerprint !== computedFingerprint)
    return invalid("worker summary fingerprint is inconsistent");
  const streamHash = requiredDigest(document.streamHash, "worker stream hash");
  const computedStreamHash = sha256Text(
    serializeCanonicalJson({
      artifactHash,
      commits: commits.map(workerStreamCommitJson),
    }),
  );
  if (streamHash !== computedStreamHash) return invalid("worker stream hash is inconsistent");
  const identity = Object.freeze({
    artifactHash,
    buildDigest,
    fingerprint: summaryFingerprint,
    shape: `${commits.length}:${commits.map((commit) => commit.transaction).join(",")}`,
  });
  return identity;
}

export function validateNativeWorkerEvidence(
  value: JsonValue | undefined,
  expectedShape?: string,
  expectedFingerprint?: string,
): NativeWorkerEvidenceIdentity {
  const values = Array.isArray(value) ? value : [value];
  if (values.length === 0) return invalid("native worker evidence is empty");
  const identities = values.map(validateNativeWorkerDocument);
  const first = identities[0];
  if (first === undefined) return invalid("native worker evidence is empty");
  if (identities.some((identity) => identity.artifactHash !== first.artifactHash)) {
    return invalid("native worker evidence contains multiple artifacts");
  }
  if (identities.some((identity) => identity.buildDigest !== first.buildDigest)) {
    return invalid("native worker evidence contains multiple builds");
  }
  const identity = Object.freeze({
    artifactHash: first.artifactHash,
    buildDigest: first.buildDigest,
    fingerprint: identities.map((item) => item.fingerprint).join("|"),
    shape: `${identities.length}:${identities.map((item) => item.shape).join("|")}`,
  });
  if (expectedShape !== undefined && identity.shape !== expectedShape) {
    return invalid("native worker evidence shape changed across samples");
  }
  if (expectedFingerprint !== undefined && identity.fingerprint !== expectedFingerprint) {
    return invalid("native worker evidence fingerprint changed across samples");
  }
  return identity;
}
