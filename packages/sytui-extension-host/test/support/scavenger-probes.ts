import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { partitionForName } from "../../src/private-runtime-scavenge-cursor.ts";
import { describeChildResult, runConcurrentWorkerProbe } from "./process-probe.ts";
import {
  FREEZE_CLEANUP_CLOCK_SOURCE,
  writeScavengerCursorAtPartition,
} from "./private-runtime-scavenge.ts";

export interface OversizedScavengingSnapshot {
  readonly source: boolean;
  readonly quarantine: boolean;
  readonly payload: number | null;
  readonly later: boolean;
}

export interface ScavengerSnapshot {
  readonly rootEntries: number;
  readonly runtimeEntries: number;
  readonly remainingEntries: number;
}

export async function runOversizedScavenger(
  source: string,
  environment: NodeJS.ProcessEnv,
): Promise<OversizedScavengingSnapshot> {
  const result = await runConcurrentWorkerProbe(source, environment);
  if (result.status !== 0)
    throw new Error(`startup scavenger failed: ${describeChildResult(result)}`);
  if (result.stderr !== "")
    throw new Error(`startup scavenger wrote stderr: ${describeChildResult(result)}`);
  return parseOversizedScavengingSnapshot(result.stdout);
}

export function requireScavengerQuarantineName(root: string, prefix: string): string {
  const name = readdirSync(root).find((entry) => entry.startsWith(prefix));
  if (name === undefined) throw new Error("oversized quarantine was not retained");
  return name;
}

export function scavengerPayloadCount(snapshot: OversizedScavengingSnapshot): number {
  return snapshot.payload ?? 0;
}

export async function reclaimOversizedQuarantine(
  initial: OversizedScavengingSnapshot,
  source: string,
  environment: NodeJS.ProcessEnv,
  runtimeRoot: string,
  quarantineName: string,
): Promise<OversizedScavengingSnapshot> {
  let snapshot = initial;
  let previousPayload = scavengerPayloadCount(initial);
  for (let pass = 0; pass < 5; pass += 1) {
    if (!snapshot.quarantine || previousPayload === 0) break;
    writeScavengerCursorAtPartition(runtimeRoot, partitionForName(quarantineName));
    snapshot = await runOversizedScavenger(source, environment);
    if (snapshot.source) throw new Error("oversized runtime source survived a scavenger pass");
    const payload = scavengerPayloadCount(snapshot);
    if (payload === 0) break;
    if (payload >= previousPayload)
      throw new Error("oversized quarantine reclamation made no payload progress");
    previousPayload = payload;
  }
  return snapshot;
}

export function parseOversizedScavengingSnapshot(value: string): OversizedScavengingSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (cause: unknown) {
    throw new Error("oversized scavenging probe returned malformed JSON", { cause });
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("oversized scavenging probe returned an invalid result");
  }
  if (!("source" in parsed) || typeof parsed.source !== "boolean") {
    throw new Error("oversized scavenging probe returned an invalid source state");
  }
  if (!("quarantine" in parsed) || typeof parsed.quarantine !== "boolean") {
    throw new Error("oversized scavenging probe returned an invalid quarantine state");
  }
  if (
    !("payload" in parsed) ||
    (parsed.payload !== null &&
      (typeof parsed.payload !== "number" || !Number.isSafeInteger(parsed.payload)))
  ) {
    throw new Error("oversized scavenging probe returned an invalid payload state");
  }
  if (!("later" in parsed) || typeof parsed.later !== "boolean") {
    throw new Error("oversized scavenging probe returned an invalid later state");
  }
  return {
    source: parsed.source,
    quarantine: parsed.quarantine,
    payload: parsed.payload,
    later: parsed.later,
  };
}

export function parseScavengerSnapshot(value: string): ScavengerSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (cause: unknown) {
    throw new Error("fair scavenger probe returned malformed JSON", { cause });
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("rootEntries" in parsed) ||
    typeof parsed.rootEntries !== "number" ||
    !Number.isSafeInteger(parsed.rootEntries) ||
    parsed.rootEntries < 0 ||
    !("runtimeEntries" in parsed) ||
    typeof parsed.runtimeEntries !== "number" ||
    !Number.isSafeInteger(parsed.runtimeEntries) ||
    parsed.runtimeEntries < 0 ||
    !("remainingEntries" in parsed) ||
    typeof parsed.remainingEntries !== "number" ||
    !Number.isSafeInteger(parsed.remainingEntries) ||
    parsed.remainingEntries < 0
  ) {
    throw new Error("fair scavenger probe returned an invalid snapshot");
  }
  return {
    rootEntries: parsed.rootEntries,
    runtimeEntries: parsed.runtimeEntries,
    remainingEntries: parsed.remainingEntries,
  };
}

export async function recoverFairScavengerPartitions(
  runtimeRoot: string,
  quarantineNames: readonly string[],
  maximumRootEntries: number,
  scannerSource: string,
  environment: NodeJS.ProcessEnv,
): Promise<number> {
  let remaining = quarantineNames.length;
  for (const quarantine of quarantineNames) {
    if (!existsSync(join(runtimeRoot, quarantine))) continue;
    writeScavengerCursorAtPartition(runtimeRoot, partitionForName(quarantine));
    const result = await runConcurrentWorkerProbe(scannerSource, environment);
    if (result.status !== 0)
      throw new Error(`fair scavenger probe failed: ${describeChildResult(result)}`);
    if (result.stderr !== "")
      throw new Error(`fair scavenger probe wrote stderr: ${describeChildResult(result)}`);
    const snapshot = parseScavengerSnapshot(result.stdout);
    if (snapshot.rootEntries > maximumRootEntries)
      throw new Error("fair scavenger grew the runtime root");
    if (snapshot.remainingEntries > remaining)
      throw new Error("fair scavenger increased the quarantine count");
    if (snapshot.runtimeEntries > quarantineNames.length)
      throw new Error("fair scavenger created a runtime directory");
    remaining = snapshot.remainingEntries;
  }
  return remaining;
}

export async function resolvePreservedOwnerBackupStages(
  runtimeRoot: string,
  privateRuntimeUrl: string,
  cleanupJournalUrl: string,
  environment: NodeJS.ProcessEnv,
): Promise<{ readonly resolved: number; readonly remaining: number }> {
  const source = [
    'import { lstatSync, readdirSync, rmSync } from "node:fs";',
    'import { join } from "node:path";',
    `const root = ${JSON.stringify(runtimeRoot)};`,
    FREEZE_CLEANUP_CLOCK_SOURCE,
    `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
    `const { openNativeCleanupJournal } = await import(${JSON.stringify(cleanupJournalUrl)});`,
    "const journal = openNativeCleanupJournal();",
    'if (journal.outcome !== "retained") throw new Error("cleanup journal unavailable");',
    "let resolved = 0;",
    "try {",
    "  for (const parentName of readdirSync(root).filter((name) => name.startsWith('sytui-node-worker-quarantine-'))) {",
    "    const parent = join(root, parentName);",
    "    for (const stageName of readdirSync(parent).filter((name) => name.startsWith('.sytui-owner-backup-remove-'))) {",
    "      const stage = join(parent, stageName);",
    "      const stats = lstatSync(stage);",
    "      const device = BigInt(stats.dev); const inode = BigInt(stats.ino);",
    '      if (journal.attestPreserved(device, inode).outcome !== "preserved") throw new Error("manual stage is not attested as preserved");',
    "      rmSync(stage, { recursive: true });",
    '      if (journal.finalize(device, inode).outcome !== "disposed") throw new Error("manual stage was not finalized");',
    "      resolved += 1;",
    "    }",
    "  }",
    "} finally { journal.close(); }",
    'if (resolved === 0) throw new Error("no preserved owner-backup stage found");',
    "initializePrivateRuntime();",
    "const remaining = readdirSync(root).filter((name) => name.startsWith('sytui-node-worker-')).length;",
    "process.stdout.write(JSON.stringify({ resolved, remaining }));",
  ].join("\n");
  const result = await runConcurrentWorkerProbe(source, environment);
  if (result.status !== 0)
    throw new Error(`preserved-stage resolution failed: ${describeChildResult(result)}`);
  if (result.stderr !== "")
    throw new Error(`preserved-stage resolution wrote stderr: ${describeChildResult(result)}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (cause: unknown) {
    throw new Error("preserved-stage resolution returned malformed JSON", { cause });
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("resolved" in parsed) ||
    typeof parsed.resolved !== "number" ||
    !Number.isSafeInteger(parsed.resolved) ||
    parsed.resolved < 1 ||
    !("remaining" in parsed) ||
    typeof parsed.remaining !== "number" ||
    !Number.isSafeInteger(parsed.remaining) ||
    parsed.remaining < 0
  ) {
    throw new Error("preserved-stage resolution returned an invalid result");
  }
  return { resolved: parsed.resolved, remaining: parsed.remaining };
}
