import {
  MAX_STRUCTURED_TOOL_PART_EXPANDED,
  graphemeMetrics,
  graphemeSegments,
  structuredToolPartActionId,
  structuredToolPartActions,
  structuredToolPartsFromAgentStream,
  type AgentStreamEntry,
  type StructuredToolPart,
  type StructuredToolPartController,
} from "@sytui/controllers";
import { View as NativeView, type UICommonProps, type UIElement } from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import { fraction, mergeLayout } from "./component-helpers.ts";
import { cleanProps, scopedNodeId, scopedView } from "./component-utils.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { Button, Text } from "./controls.ts";
import { EmptyState } from "./states.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { RichTextBlocks } from "./rich-text-blocks.ts";
import { withResponsiveColumns } from "./responsive.ts";

export const DEFAULT_STRUCTURED_TOOL_PART_MATERIALIZED = 128;
export const MAX_STRUCTURED_TOOL_PART_RENDER_LENGTH = 16_384;
const MAX_STRUCTURED_TOOL_PART_PREVIEW_LENGTH = 512;

export interface StructuredToolPartsProps extends UICommonProps {
  readonly controller?: StructuredToolPartController;
  readonly parts?: readonly StructuredToolPart[];
  /** Existing AgentStream rows are projected lazily into stable tool parts. */
  readonly entries?: readonly AgentStreamEntry[];
  readonly label?: string;
  readonly maxMaterialized?: number;
  readonly offset?: number;
  readonly followTail?: boolean;
  readonly emptyLabel?: string;
  /** Terminal width used to stack tool actions in narrow viewports. */
  readonly columns?: number;
}

/**
 * Bounded tool-call details with keyboard/pointer-equivalent actions. The
 * controller owns lifecycle changes; this component only emits descriptors.
 */
export const StructuredToolParts: CatalogueComponent<StructuredToolPartsProps> = (
  props: StructuredToolPartsProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => StructuredToolParts(resolvedProps));
  }
  const {
    children,
    controller,
    parts: suppliedParts,
    entries,
    label = "tool parts",
    maxMaterialized = DEFAULT_STRUCTURED_TOOL_PART_MATERIALIZED,
    offset = 0,
    followTail = true,
    emptyLabel = "no tool parts",
    columns,
    ...rest
  } = props;
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  const safeColumns = boundedColumns(columns);
  const limit = boundedMaterialized(maxMaterialized);
  const source = controller?.snapshot.parts ?? suppliedParts;
  const logicalCount =
    controller?.snapshot.parts.length ?? suppliedParts?.length ?? entries?.length ?? 0;
  const windowLimit = materializedLimit(logicalCount, limit);
  const window = materializeWindow(controller, source, entries, windowLimit, offset, followTail);
  const content = toolPartContent(window, logicalCount, emptyLabel, rest.id, narrow, safeColumns);
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? content : [...content, children],
      label,
      style: mergeLayout(rest.style, {
        direction: "column",
        width: rest.style?.layout?.width ?? fraction(1),
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: {
        ...rest.semantics,
        role: "log",
        name: rest.semantics?.name ?? label,
        value:
          rest.semantics?.value ??
          `${String(logicalCount)} ${logicalCount === 1 ? "tool part" : "tool parts"}`,
        description:
          rest.semantics?.description ??
          (followTail ? "following tail" : "scroll position retained"),
      },
    }),
  );
};

function materializedLimit(logicalCount: number, limit: number): number {
  return logicalCount > limit ? Math.max(1, limit - 1) : limit;
}

function materializeWindow(
  controller: StructuredToolPartController | undefined,
  source: readonly StructuredToolPart[] | undefined,
  entries: readonly AgentStreamEntry[] | undefined,
  limit: number,
  offset: number,
  followTail: boolean,
): readonly StructuredToolPart[] {
  if (controller !== undefined) return controller.materialize(limit, offset, followTail);
  if (source !== undefined) return materializeParts(source, limit, offset, followTail);
  return materializeEntries(entries ?? [], limit, offset, followTail);
}

function toolPartContent(
  window: readonly StructuredToolPart[],
  logicalCount: number,
  emptyLabel: string,
  ownerId: UICommonProps["id"],
  narrow: boolean,
  columns: number,
): UIElement[] {
  const content =
    window.length === 0
      ? [EmptyState({ message: emptyLabel })]
      : window.map((part, index) => toolPartRow(part, ownerId, index, narrow, columns));
  const omitted = Math.max(0, logicalCount - window.length);
  if (omitted > 0)
    content.unshift(Text({ text: `tool parts: ${String(omitted)} omitted`, tone: "muted" }));
  return content;
}

function toolPartRow(
  part: StructuredToolPart,
  ownerId: UICommonProps["id"],
  index: number,
  narrow: boolean,
  columns: number,
): UIElement {
  const expanded = part.expanded === true;
  const title = bounded(
    part.title ?? part.toolName ?? part.kind,
    MAX_STRUCTURED_TOOL_PART_PREVIEW_LENGTH,
  );
  const payload = payloadText(part);
  const visiblePayload = bounded(
    expanded ? payload : payload.replace(/\s+/gu, " "),
    expanded ? MAX_STRUCTURED_TOOL_PART_RENDER_LENGTH : MAX_STRUCTURED_TOOL_PART_PREVIEW_LENGTH,
  );
  const payloadContent = toolPartPayload(part, title, visiblePayload, narrow, columns);
  const actionChildren: UIElement[] = [
    Button({
      id: scopedNodeId(ownerId, "tool-part-toggle", part.id, index),
      label: expanded ? "collapse tool part" : "expand tool part",
      commandId: expanded ? "tool-part.collapse" : "tool-part.expand",
      bindings: [
        createActionBinding({
          actionId: structuredToolPartActionId(
            part.id,
            expanded ? "collapse" : "expand",
            part.attemptToken,
          ),
          commandId: expanded ? "tool-part.collapse" : "tool-part.expand",
          title: expanded ? `collapse ${title}` : `expand ${title}`,
          keyboardRoutes: [{ keys: ["Enter"] }],
        }),
      ],
      children: Text({ text: expanded ? "collapse" : "expand", tone: "muted" }),
    }),
  ];
  for (const action of structuredToolPartActions(part)) {
    actionChildren.push(
      Button({
        id: scopedNodeId(ownerId, `tool-part-${action.kind}`, action.partId, index),
        label: action.kind,
        commandId: action.commandId,
        bindings: [
          createActionBinding({
            actionId: action.id,
            commandId: action.commandId,
            title: `${action.kind} ${title}`,
            disabled: !action.enabled,
            keyboardRoutes: [{ keys: [action.kind === "retry" ? "r" : "Escape"] }],
          }),
        ],
        children: Text({ text: action.kind, tone: action.kind === "retry" ? "accent" : "danger" }),
      }),
    );
  }
  const relation =
    part.parentCallId === undefined && part.background !== true
      ? undefined
      : Text({
          text:
            part.background === true
              ? `background task${part.parentCallId === undefined ? "" : ` · parent ${part.parentCallId}`}`
              : `parent ${part.parentCallId}`,
          tone: "muted",
        });
  return scopedView(
    {
      children: [
        Text({ text: `${part.status} · ${title}`, tone: statusTone(part.status) }),
        ...(relation === undefined ? [] : [relation]),
        payloadContent,
        NativeView({
          children: actionChildren,
          style: {
            layout: {
              direction: narrow ? "column" : "row",
              width: fraction(1),
              overflow: "clip",
            },
          },
        }),
      ],
      label: title,
      semantics: {
        role: "listitem",
        name: title,
        value: narrow
          ? bounded(
              `${part.status} · ${part.callId} · ${visiblePayload}`,
              MAX_STRUCTURED_TOOL_PART_PREVIEW_LENGTH,
            )
          : `${part.status} · ${part.callId}`,
      },
      style: { layout: { direction: "column", width: fraction(1), overflow: "clip" } },
    },
    ownerId,
    "structured-tool-part",
    part.id,
    index,
  );
}

function toolPartPayload(
  part: StructuredToolPart,
  title: string,
  visiblePayload: string,
  narrow: boolean,
  columns: number,
): UIElement {
  if (!narrow)
    return Text({ text: visiblePayload, tone: part.kind === "error" ? "danger" : "default" });
  const columnsForPayload = Math.max(1, columns - 2);
  const tone = part.kind === "error" ? ("danger" as const) : undefined;
  return RichTextBlocks({
    blocks: narrowPayloadLines(visiblePayload, columnsForPayload).map((line) => ({
      kind: "paragraph" as const,
      runs: [{ text: line, ...(tone === undefined ? {} : { tone }) }],
    })),
    columns: columnsForPayload,
    gap: 0,
    label: `${title} payload`,
    selectable: false,
    wrap: true,
  });
}

function narrowPayloadLines(value: string, columns: number): readonly string[] {
  const lines: string[] = [];
  for (const sourceLine of value.split("\n")) {
    if (sourceLine.length === 0) {
      lines.push("");
      continue;
    }
    let line = "";
    let width = 0;
    for (const token of sourceLine.split(/(\s+)/u)) {
      if (token.length === 0) continue;
      const tokenWidth = textCellWidth(token);
      if (token.trim().length === 0) {
        if (line.length > 0) {
          line += token;
          width += tokenWidth;
        }
        continue;
      }
      if (tokenWidth > columns) {
        if (line.length > 0) lines.push(line.trimEnd());
        const chunks = wrapGraphemes(token, columns);
        for (let index = 0; index < chunks.length - 1; index += 1) {
          const chunk = chunks[index];
          if (chunk !== undefined) lines.push(chunk);
        }
        line = chunks.at(-1) ?? "";
        width = textCellWidth(line);
        continue;
      }
      if (line.length > 0 && width + tokenWidth > columns) {
        lines.push(line.trimEnd());
        line = "";
        width = 0;
      }
      line += token;
      width += tokenWidth;
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

function wrapGraphemes(value: string, columns: number): readonly string[] {
  const chunks: string[] = [];
  let line = "";
  let width = 0;
  for (const segment of graphemeSegments(value)) {
    const segmentWidth = textCellWidth(segment.text);
    if (line.length > 0 && width + segmentWidth > columns) {
      chunks.push(line);
      line = "";
      width = 0;
    }
    line += segment.text;
    width += segmentWidth;
  }
  if (line.length > 0 || chunks.length === 0) chunks.push(line);
  return chunks;
}

function textCellWidth(value: string): number {
  return graphemeMetrics(value).widths.reduce((total, width) => total + width, 0);
}

function payloadText(part: StructuredToolPart): string {
  const payload = (() => {
    switch (part.kind) {
      case "input":
        return `input: ${part.input}`;
      case "output":
        return `output: ${part.output}`;
      case "error":
        return `error: ${part.error}`;
      case "progress":
        return `progress: ${String(Math.round(part.progress * 100))}%${part.detail === undefined ? "" : ` · ${part.detail}`}`;
      case "tool-hint":
        return `hint: ${part.hint}`;
    }
  })();
  return part.kind === "error" || part.error === undefined
    ? payload
    : `error: ${part.error} · ${payload}`;
}

function statusTone(
  status: StructuredToolPart["status"],
): "default" | "success" | "danger" | "accent" | "muted" {
  if (status === "completed") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "accent";
  if (status === "cancelled") return "muted";
  return "default";
}

function materializeParts(
  parts: readonly StructuredToolPart[],
  limit: number,
  offset: number,
  followTail: boolean,
): readonly StructuredToolPart[] {
  const start = windowStart(parts.length, limit, offset, followTail);
  return parts.slice(start, start + limit);
}

function materializeEntries(
  entries: readonly AgentStreamEntry[],
  limit: number,
  offset: number,
  followTail: boolean,
): readonly StructuredToolPart[] {
  const start = windowStart(entries.length, limit, offset, followTail);
  return structuredToolPartsFromAgentStream(entries.slice(start, start + limit));
}

function windowStart(total: number, limit: number, offset: number, followTail: boolean): number {
  return followTail
    ? Math.max(0, total - limit)
    : Math.min(Math.max(0, Math.floor(offset)), Math.max(0, total - limit));
}

function boundedMaterialized(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_STRUCTURED_TOOL_PART_MATERIALIZED;
  return Math.max(1, Math.min(MAX_STRUCTURED_TOOL_PART_EXPANDED, Math.floor(value)));
}

function bounded(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, limit)}...`;
}
