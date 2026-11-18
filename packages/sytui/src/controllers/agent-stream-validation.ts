import { invalidInput, type ControllerResult } from "./shared.ts";
import {
  MAX_AGENT_STREAM_ID_LENGTH,
  MAX_AGENT_STREAM_TEXT_LENGTH,
  type AgentStreamEntry,
  type AgentStreamEntryKind,
  type AgentStreamEntryStatus,
  type AgentStreamUpdate,
} from "./agent-stream-types.ts";
import { success, failure } from "../runtime/result.ts";
import { utf8ByteLength } from "../runtime/text.ts";

export function normalizeEntries(entries: readonly AgentStreamEntry[]): AgentStreamEntry[] {
  const normalized: AgentStreamEntry[] = [];
  const ids = new Set<string>();
  for (const entry of entries) {
    const value = normalizeEntry(entry);
    if (!value.ok) throw new Error(value.error.received.join(" "));
    if (ids.has(value.value.id)) {
      throw new Error(`duplicate stream entry ${value.value.id}`);
    }
    ids.add(value.value.id);
    normalized.push(value.value);
  }
  return normalized;
}

export function isAgentStreamEntryArray(value: unknown): value is readonly AgentStreamEntry[] {
  return Array.isArray(value);
}

export function isAgentStreamUpdate(value: unknown): value is AgentStreamUpdate {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const id: unknown = Reflect.get(value, "id");
  const patch: unknown = Reflect.get(value, "patch");
  return (
    typeof id === "string" && typeof patch === "object" && patch !== null && !Array.isArray(patch)
  );
}

export function normalizeEntry(entry: AgentStreamEntry): ControllerResult<AgentStreamEntry> {
  if (
    typeof entry.id !== "string" ||
    entry.id.length === 0 ||
    entry.id.length > MAX_AGENT_STREAM_ID_LENGTH ||
    typeof entry.content !== "string" ||
    entry.content.length > MAX_AGENT_STREAM_TEXT_LENGTH ||
    !isKind(entry.kind) ||
    !isStatus(entry.status) ||
    (entry.title !== undefined &&
      (typeof entry.title !== "string" || entry.title.length > MAX_AGENT_STREAM_TEXT_LENGTH)) ||
    (entry.tool !== undefined &&
      (typeof entry.tool !== "string" || entry.tool.length > MAX_AGENT_STREAM_TEXT_LENGTH)) ||
    (entry.error !== undefined &&
      (typeof entry.error !== "string" || entry.error.length > MAX_AGENT_STREAM_TEXT_LENGTH))
  ) {
    return failure(
      invalidInput("agentStream.entry", "unbounded or malformed entry", "bounded stream fields"),
    );
  }
  return success(
    Object.freeze({
      id: entry.id,
      kind: entry.kind,
      status: entry.status,
      content: entry.content,
      ...(entry.title === undefined ? {} : { title: entry.title }),
      ...(entry.tool === undefined ? {} : { tool: entry.tool }),
      ...(entry.error === undefined ? {} : { error: entry.error }),
    }),
  );
}

export function byteLength(entry: AgentStreamEntry): number {
  return (
    utf8ByteLength(entry.id) +
    1 +
    utf8ByteLength(entry.title ?? "") +
    1 +
    utf8ByteLength(entry.content) +
    1 +
    utf8ByteLength(entry.tool ?? "") +
    1 +
    utf8ByteLength(entry.error ?? "")
  );
}

export function boundedMaximum(value: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error("stream bounds must be positive integers");
  return Math.min(value, maximum);
}

export function isLegalStatusTransition(
  current: AgentStreamEntryStatus,
  next: AgentStreamEntryStatus,
): boolean {
  return (
    current === next ||
    current === "queued" ||
    (current === "running" && (next === "completed" || next === "failed" || next === "cancelled"))
  );
}

function isKind(value: string): value is AgentStreamEntryKind {
  return value === "assistant" || value === "tool" || value === "reasoning" || value === "system";
}

function isStatus(value: string): value is AgentStreamEntryStatus {
  return (
    value === "queued" ||
    value === "running" ||
    value === "completed" ||
    value === "failed" ||
    value === "cancelled"
  );
}
