import {
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import type { UnicodeProfileId } from "@sytui/core";
import type { ComposerPartStyles, UIPartStyle } from "./component-types.ts";
import { cells, fraction, mergeLayout, mergeUIStyle } from "./component-helpers.ts";
import { applyPartStyle } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { mergeUIClassName } from "./theme.ts";
import {
  MAX_COMPOSER_LABEL_LENGTH,
  MAX_COMPOSER_TOOL_DETAIL_LENGTH,
  type ComposerStatus,
  type ComposerTool,
  type ComposerToolStatus,
} from "./composer-model.ts";
import { boundedOptional, boundedText } from "./composer-validation.ts";
import type { ComposerState } from "./composer-state.ts";

export function renderStatus(
  status: ComposerStatus,
  statusMessage: string | undefined,
  error: string | undefined,
  label: string,
  partStyle: UIPartStyle | undefined,
): UIElement | undefined {
  const effectiveError =
    error ?? (status === "error" ? (statusMessage ?? "unable to submit") : undefined);
  if (effectiveError === undefined && status !== "loading" && statusMessage === undefined) {
    return undefined;
  }
  const message =
    effectiveError ?? (status === "loading" ? (statusMessage ?? "working...") : statusMessage);
  if (message === undefined) return undefined;
  const tone =
    effectiveError === undefined ? (status === "success" ? "success" : "muted") : "danger";
  const surface = NativeView({
    children: Text({ text: message, tone }),
    label: effectiveError === undefined ? `${label} status` : `${label} error`,
    style: statusStyle(),
    semantics: {
      role: "status",
      name: effectiveError === undefined ? `${label} status` : `${label} error`,
      value: message,
      ...(effectiveError === undefined ? {} : { description: "review the message and try again" }),
      live: effectiveError === undefined ? "polite" : "assertive",
    },
  });
  return applyPartStyle(surface, partStyle);
}

export function renderAttachments(
  attachments: UIChild | undefined,
  label: string,
  partStyle: UIPartStyle | undefined,
): UIElement | undefined {
  if (attachments === undefined) return undefined;
  const children = flattenChildren(attachments);
  if (children.length === 0) return undefined;
  const surface = NativeView({
    children,
    label: `${label} attachments`,
    style: {
      layout: {
        direction: "row",
        width: fraction(1),
        height: cells(1),
        gap: 1,
        padding: 0,
        overflow: "clip",
      },
    },
    semantics: {
      role: "region",
      name: `${label} attachments`,
      value: "attachments",
    },
  });
  return applyPartStyle(surface, partStyle);
}

export function renderTools(
  tools: readonly ComposerTool[],
  label: string,
  columns: number,
  profile: UnicodeProfileId | undefined,
  partStyle: UIPartStyle | undefined,
  toolPartStyle: UIPartStyle | undefined,
): UIElement {
  const safeLabel = boundedText(label, MAX_COMPOSER_LABEL_LENGTH, "tools");
  const surface = NativeView({
    children: tools.map((tool) => renderTool(tool, columns, profile, toolPartStyle)),
    label: safeLabel,
    style: {
      layout: {
        direction: "column",
        width: fraction(1),
        overflow: "clip",
      },
    },
    semantics: {
      role: "list",
      name: safeLabel,
      value: `${String(tools.length)} tool${tools.length === 1 ? "" : "s"}`,
    },
  });
  return applyPartStyle(surface, partStyle);
}

function renderTool(
  tool: ComposerTool,
  columns: number,
  profile: UnicodeProfileId | undefined,
  partStyle: UIPartStyle | undefined,
): UIElement {
  const label = boundedText(tool.label, MAX_COMPOSER_LABEL_LENGTH, "tool");
  const detail = boundedOptional(tool.detail, MAX_COMPOSER_TOOL_DETAIL_LENGTH);
  const state = toolStatusLabel(tool.status);
  const suffix = detail === undefined ? ` ${state}` : ` ${state}: ${detail}`;
  const text = fitColumns(`${toolMarker(tool.status)} ${label}${suffix}`, columns, profile);
  const surface = NativeView({
    id: tool.id,
    children: Text({ text }),
    label,
    style: {
      layout: { direction: "row", width: fraction(1), overflow: "clip" },
    },
    semantics: {
      role: "listitem",
      name: label,
      value: detail === undefined ? state : `${state}: ${detail}`,
    },
  });
  return applyPartStyle(surface, partStyle);
}
interface ComposerSurfaceStyles {
  readonly rootClassName: UICommonProps["className"] | undefined;
  readonly rootStyle: UIStyle | undefined;
  readonly editor: UIPartStyle | undefined;
  readonly actions: UIPartStyle | undefined;
  readonly submit: UIPartStyle | undefined;
  readonly cancel: UIPartStyle | undefined;
  readonly status: UIPartStyle | undefined;
  readonly tools: UIPartStyle | undefined;
  readonly tool: UIPartStyle | undefined;
  readonly attachments: UIPartStyle | undefined;
}

export function composerSurfaceStyles(
  sourceClassName: UICommonProps["className"] | undefined,
  sourceStyle: UIStyle | undefined,
  partStyles: ComposerPartStyles | undefined,
): ComposerSurfaceStyles {
  const rootStyle = mergeUIStyle(sourceStyle, partStyles?.root?.style);
  const rootClassName = mergeUIClassName(sourceClassName, partStyles?.root?.className);
  const inherited = surfacePartStyle(
    mergeUIClassName(
      surfaceVisualClassName(sourceClassName),
      surfaceVisualClassName(partStyles?.root?.className),
    ),
    rootStyle,
  );
  return {
    rootClassName,
    rootStyle,
    editor: mergeSurfacePartStyle(inherited, partStyles?.editor),
    actions: mergeSurfacePartStyle(inherited, partStyles?.actions),
    submit: controlVisualPartStyle(mergeSurfacePartStyle(inherited, partStyles?.submit), "submit"),
    cancel: controlVisualPartStyle(mergeSurfacePartStyle(inherited, partStyles?.cancel), "cancel"),
    status: mergeSurfacePartStyle(inherited, partStyles?.status),
    tools: mergeSurfacePartStyle(inherited, partStyles?.tools),
    tool: mergeSurfacePartStyle(inherited, partStyles?.tool),
    attachments: mergeSurfacePartStyle(inherited, partStyles?.attachments),
  };
}

type ComposerActionStyle = NonNullable<ComposerPartStyles["submit"]>;
type ComposerActionVisualStyle = NonNullable<ComposerActionStyle["style"]>;

function controlVisualPartStyle(
  part: UIPartStyle | undefined,
  name: "submit" | "cancel",
): UIPartStyle | undefined {
  if (part === undefined) return undefined;
  const style = controlVisualStyle(part.style, name);
  return {
    ...(part.className === undefined ? {} : { className: part.className }),
    ...(style === undefined ? {} : { style }),
  };
}

function controlVisualStyle(value: unknown, name: "submit" | "cancel"): UIStyle | undefined {
  if (value === undefined) return undefined;
  if (!isComposerActionStyle(value)) {
    throw invalidControlPartStyle(name, "style accepts paint and glyphProfile only");
  }
  return surfaceVisualStyle(value);
}

function isComposerActionStyle(value: unknown): value is ComposerActionVisualStyle {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => key === "paint" || key === "glyphProfile")
  );
}

function invalidControlPartStyle(name: "submit" | "cancel", reason: string): TypeError {
  return new TypeError(
    `Composer partStyles.${name} ${reason}; use paint/glyphProfile or supported visual class tokens`,
  );
}

function surfacePartStyle(
  className: UICommonProps["className"] | undefined,
  style: UIStyle | undefined,
): UIPartStyle | undefined {
  const visualStyle = surfaceVisualStyle(style);
  if (className === undefined && visualStyle === undefined) return undefined;
  return {
    ...(className === undefined ? {} : { className }),
    ...(visualStyle === undefined ? {} : { style: visualStyle }),
  };
}

function surfaceVisualStyle(style: UIStyle | undefined): UIStyle | undefined {
  if (style === undefined) return undefined;
  const visual: UIStyle = {
    ...(style.paint === undefined ? {} : { paint: style.paint }),
    ...(style.glyphProfile === undefined ? {} : { glyphProfile: style.glyphProfile }),
  };
  return Object.keys(visual).length === 0 ? undefined : visual;
}

function surfaceVisualClassName(
  className: UICommonProps["className"] | undefined,
): UICommonProps["className"] | undefined {
  if (typeof className !== "string") return className;
  const visual = className
    .split(/\s+/u)
    .filter((token) => !isLayoutClassName(token))
    .join(" ");
  return visual.length === 0 ? undefined : mergeUIClassName(visual, undefined);
}

function isLayoutClassName(token: string): boolean {
  const name = token.slice(token.lastIndexOf(":") + 1);
  if (TEXT_ALIGNMENT_CLASS_NAMES.has(name) || FLEX_LAYOUT_CLASS_NAMES.has(name)) return true;
  return (
    name === "row" ||
    name === "col" ||
    name === "grow" ||
    /^(?:gap|p|px|py|pt|pr|pb|pl|pbs|pbe|w|h|min-w|min-h|max-w|max-h|overflow|scrollbar|justify|items|content|self|place|space|divide|flex|basis|grow|shrink|order|grid|auto-cols|auto-rows|col|row)-/u.test(
      name,
    )
  );
}

const TEXT_ALIGNMENT_CLASS_NAMES = new Set([
  "text-left",
  "text-center",
  "text-right",
  "text-start",
  "text-end",
  "text-ellipsis",
  "text-justify",
  "text-nowrap",
  "text-wrap",
  "text-balance",
  "text-pretty",
]);

const FLEX_LAYOUT_CLASS_NAMES = new Set(["flex", "inline-flex", "grid", "inline-grid"]);

function mergeSurfacePartStyle(
  base: UIPartStyle | undefined,
  override: UIPartStyle | undefined,
): UIPartStyle | undefined {
  if (base === undefined) return override;
  if (override === undefined) return base;
  const className = mergeUIClassName(base.className, override.className);
  const style = mergeUIStyle(base.style, override.style);
  return {
    ...(className === undefined ? {} : { className }),
    ...(style === undefined ? {} : { style }),
  };
}

export function composerPartClassName(
  part: UIPartStyle | undefined,
): UICommonProps["className"] | undefined {
  return part?.className;
}

export function composerPartStyle(part: UIPartStyle | undefined): UIStyle | undefined {
  return part?.style;
}

export function composerStyle(style: UIStyle | undefined): UIStyle {
  return mergeLayout(style, {
    direction: "column",
    width: fraction(1),
    gap: style?.layout?.gap ?? 0,
    overflow: style?.layout?.overflow ?? "clip",
  });
}

function statusStyle(): UIStyle {
  return {
    layout: {
      direction: "row",
      width: fraction(1),
      height: cells(1),
      padding: 0,
      overflow: "clip",
    },
  };
}

export function composerSemantics(
  source: UISemantics | undefined,
  label: string,
  disabled: boolean,
  loading: boolean,
  status: ComposerStatus,
  toolCount: number,
): UISemantics {
  const description = [
    source?.description,
    loading ? "loading" : undefined,
    toolCount === 0 ? undefined : `${String(toolCount)} tool${toolCount === 1 ? "" : "s"}`,
  ]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join("; ");
  return {
    ...source,
    role: "region",
    name: source?.name ?? label,
    ...(description.length === 0 ? {} : { description }),
    state: { ...source?.state, disabled, expanded: loading },
    value: source?.value ?? status,
  };
}
function fitColumns(value: string, columns: number, profile: UnicodeProfileId | undefined): string {
  void columns;
  void profile;
  return value;
}

function toolMarker(status: ComposerToolStatus): string {
  switch (status) {
    case "queued":
      return "[ ]";
    case "running":
      return "[~]";
    case "success":
      return "[x]";
    case "error":
      return "[!]";
    case "cancelled":
      return "[-]";
  }
}

function toolStatusLabel(status: ComposerToolStatus): string {
  switch (status) {
    case "queued":
      return "queued";
    case "running":
      return "running";
    case "success":
      return "complete";
    case "error":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
}
export function composerContent(options: {
  readonly children: UIChild | undefined;
  readonly state: ComposerState;
  readonly attachments: UIChild | undefined;
  readonly toolLabel: string;
  readonly unicodeProfile: UnicodeProfileId | undefined;
  readonly surfaces: ComposerSurfaceStyles;
  readonly editor: UIElement;
  readonly controls: UIElement;
}): UIChild[] {
  const { children, state, attachments, toolLabel, unicodeProfile, surfaces, editor, controls } =
    options;
  const status = renderStatus(
    state.effectiveStatus,
    state.statusMessage,
    state.error,
    state.label,
    surfaces.status,
  );
  const attachmentSurface = renderAttachments(attachments, state.label, surfaces.attachments);
  const tools =
    state.tools.length === 0
      ? undefined
      : renderTools(
          state.tools,
          toolLabel,
          state.columns,
          unicodeProfile,
          surfaces.tools,
          surfaces.tool,
        );
  const content: UIChild[] = [];
  if (attachmentSurface !== undefined) content.push(attachmentSurface);
  content.push(editor, controls);
  if (status !== undefined) content.push(status);
  if (tools !== undefined) content.push(tools);
  if (children !== undefined) content.push(...flattenChildren(children));
  return content;
}

export function flattenChildren(children: UIChild): UIChild[] {
  if (isUIChildArray(children)) return children.flatMap((child) => flattenChildren(child));
  if (children === null || typeof children === "boolean") return [];
  return [children];
}

function isUIChildArray(value: UIChild): value is readonly UIChild[] {
  return Array.isArray(value);
}
