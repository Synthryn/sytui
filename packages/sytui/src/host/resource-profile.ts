import { type ResourceProfile, validateContractValue } from "../spec/index.ts";

/**
 * Only the output budgets: the terminal runner cannot enforce runtime or persistence limits.
 */
export interface TerminalResourceProfile {
  readonly profileId: string;
  readonly revision: "0.1";
  readonly outputBytes: number;
  readonly terminalOperations: number;
  readonly writeBoundaries: number;
}

const DEFAULT_TERMINAL_RESOURCE_PROFILE: ResourceProfile = Object.freeze({
  profileId: "sytui.default",
  revision: "0.1",
  memoryBytes: 16_777_216,
  stackBytes: 1_048_576,
  executionMicros: 1_000_000,
  hostCallMicros: 100_000,
  messageBytes: 4_194_304,
  sceneNodes: 4_096,
  sceneDepth: 256,
  pendingTasks: 64,
  eventsPerSecond: 1_000,
  outputBytes: 4_194_304,
  terminalOperations: 65_536,
  writeBoundaries: 16_384,
  persistentStateBytes: 0,
  restartsPerMinute: 10,
});

export function normalizeTerminalResourceProfile(
  profile: TerminalResourceProfile,
): ResourceProfile {
  return Object.freeze({
    ...DEFAULT_TERMINAL_RESOURCE_PROFILE,
    profileId: profile.profileId,
    revision: profile.revision,
    outputBytes: profile.outputBytes,
    terminalOperations: profile.terminalOperations,
    writeBoundaries: profile.writeBoundaries,
  });
}

export function isValidTerminalResourceProfile(profile: TerminalResourceProfile): boolean {
  return validateContractValue("ResourceProfile", normalizeTerminalResourceProfile(profile)).ok;
}
