import { AgentStream } from "../agent-stream.ts";
import { ApprovalQueue } from "../approval-queue.ts";
import { QuestionQueue } from "../question-queue.ts";
import { StructuredToolParts } from "../structured-tool-parts.ts";
import { component } from "./registry-support.ts";
import type { CatalogueDefinition } from "./registry-types.ts";
import { feedbackStates } from "./definitions-model.ts";

export const agentDefinitions: readonly CatalogueDefinition[] = [
  component(
    AgentStream,
    "AgentStream",
    "agent",
    ["entries", "status", "followTail"],
    feedbackStates,
    { entries: [] },
  ),
  component(
    StructuredToolParts,
    "StructuredToolParts",
    "agent",
    ["parts", "entries", "followTail"],
    feedbackStates,
    { parts: [] },
  ),
  component(
    ApprovalQueue,
    "ApprovalQueue",
    "agent",
    ["requests", "maxVisible", "emptyLabel"],
    feedbackStates,
    { requests: [] },
  ),
  component(
    QuestionQueue,
    "QuestionQueue",
    "agent",
    ["pending", "history", "columns"],
    feedbackStates,
    { pending: [], history: [], columns: 80 },
  ),
];
