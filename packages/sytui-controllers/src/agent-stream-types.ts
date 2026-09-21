import type { ControllerSnapshot } from "./shared.ts";
import {
  MAX_STREAM_ID_LENGTH,
  MAX_STREAM_TEXT_LENGTH,
  type AgentStreamTextDelta,
} from "./agent-stream-text.ts";

export type AgentStreamEntryStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type AgentStreamEntryKind = "assistant" | "tool" | "reasoning" | "system";

export interface AgentStreamEntry {
  readonly id: string;
  readonly kind: AgentStreamEntryKind;
  readonly status: AgentStreamEntryStatus;
  readonly title?: string;
  readonly content: string;
  readonly tool?: string;
  readonly error?: string;
}

export type AgentStreamPatch = Readonly<Partial<Omit<AgentStreamEntry, "id">>>;

/** One keyed mutation in a coalesced stream update. */
export interface AgentStreamUpdate {
  readonly id: string;
  readonly patch: AgentStreamPatch;
}

/** Receipt for an admitted text mutation without enumerating the stream. */
export interface AgentStreamTextDeltaReceipt {
  readonly id: string;
  readonly kind: AgentStreamTextDelta["kind"];
  readonly sourceBytes: number;
  readonly bytes: number;
  readonly truncated: boolean;
  readonly snapshot: AgentStreamSnapshot;
}

export interface AgentStreamControllerOptions {
  readonly entries?: readonly AgentStreamEntry[];
  readonly maxEntries?: number;
  readonly maxBytes?: number;
}

export interface AgentStreamSnapshot extends ControllerSnapshot {
  readonly kind: "agent-stream";
  readonly entries: readonly AgentStreamEntry[];
  readonly maxEntries: number;
  readonly maxBytes: number;
  readonly bytes: number;
  readonly activeId: string | null;
  readonly trimmed: number;
}

/** Bounded logical window over the stream's indexed entries. */
export interface AgentStreamWindow {
  readonly entries: readonly AgentStreamEntry[];
  readonly end: number;
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
  readonly start: number;
  readonly total: number;
}

export const MAX_AGENT_STREAM_ENTRIES = 65_536;
export const MAX_AGENT_STREAM_BYTES = 16 * 1024 * 1024;
export const MAX_AGENT_STREAM_TEXT_LENGTH = MAX_STREAM_TEXT_LENGTH;
export const MAX_AGENT_STREAM_ID_LENGTH = MAX_STREAM_ID_LENGTH;
export const MAX_AGENT_STREAM_MATERIALIZED = 1_024;
