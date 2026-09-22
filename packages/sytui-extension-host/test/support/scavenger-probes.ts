import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { partitionForName } from "../../src/private-runtime-scavenge-cursor.ts";
import { describeChildResult, runConcurrentWorkerProbe } from "./process-probe.ts";
import { writeScavengerCursorAtPartition } from "./private-runtime-scavenge.ts";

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
    if (!snapshot.quarantine) break;
    writeScavengerCursorAtPartition(runtimeRoot, partitionForName(quarantineName));
    snapshot = await runOversizedScavenger(source, environment);
    if (snapshot.source) throw new Error("oversized runtime source survived a scavenger pass");
    const payload = scavengerPayloadCount(snapshot);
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
