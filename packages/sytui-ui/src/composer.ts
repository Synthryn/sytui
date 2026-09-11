import type { CatalogueComponent, ComposerPartStyles, UIPartStyle } from "./component-types.ts";
import {
  createElement,
  retainInputControllerMetadata,
  View as NativeView,
  type UIActionBinding,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import type { UnicodeProfileId } from "@sytui/core";
import { boundedGraphemePrefix, type TextInputController } from "@sytui/controllers";
import { createActionBinding } from "./actions.ts";
import {
  cells,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withDisabled,
  withRole,
  withValue,
} from "./component-helpers.ts";
import {
  actionBindings,
  applyPartStyle,
  boundedComponentId,
  cleanProps,
} from "./component-utils.ts";
import { Button, Text } from "./controls.ts";
import { Editor } from "./overlays.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
import { mergeUIClassName } from "./theme.ts";

export const DEFAULT_COMPOSER_COLUMNS = 80;
export const DEFAULT_COMPOSER_HEIGHT = 1;
export const MAX_COMPOSER_LABEL_LENGTH = 4_096;
export const MAX_COMPOSER_MESSAGE_LENGTH = 16_384;
export const MAX_COMPOSER_TOOL_DETAIL_LENGTH = 4_096;
export const MAX_COMPOSER_TOOLS = 256;

export type ComposerStatus = "idle" | "loading" | "error" | "success";

export type ComposerToolStatus = "queued" | "running" | "success" | "error" | "cancelled";

export interface ComposerTool {
  readonly id: UIKey;
  readonly label: string;
  readonly status: ComposerToolStatus;
  readonly detail?: string;
}

export type ComposerToolState = ComposerTool;

export interface ComposerProps extends UICommonProps {
  readonly label?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly controller?: TextInputController;
  readonly disabled?: boolean;
  /** Disables submission while keeping the cancel action available. */
  readonly loading?: boolean;
  readonly status?: ComposerStatus;
  readonly statusMessage?: string;
  /** Alias for statusMessage when a caller already has a generic message field. */
  readonly message?: string;
  readonly error?: string;
  readonly columns?: number;
  /** Unicode width profile used for text-first tool rows. */
  readonly unicodeProfile?: UnicodeProfileId;
  readonly height?: number;
  readonly submitLabel?: string;
  readonly cancelLabel?: string;
  readonly submitCommandId?: string;
  readonly cancelCommandId?: string;
  readonly showCancel?: boolean;
  readonly tools?: readonly ComposerTool[];
  /** Alias for tools for callers that model tool rows as state records. */
  readonly toolStates?: readonly ComposerToolState[];
  readonly toolLabel?: string;
  /** Optional one-row content slot adjacent to the editor and action rail. */
  readonly attachments?: UIChild;
  /** Caller-owned visual styles for the bounded Composer surfaces. */
  readonly partStyles?: ComposerPartStyles;
}

/**
 * Composes a bounded prompt editor with lifecycle feedback and tool rows.
 * Actions are exposed as portable bindings; applications own submission and
 * cancellation state through their action registry.
 */
export const Composer: CatalogueComponent<ComposerProps> = (props: ComposerProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Composer(resolvedProps));
  }
  const {
    children,
    label: sourceLabel = "composer",
    value,
    placeholder = "write a message",
    controller,
    disabled = false,
    loading = false,
    status = "idle",
    statusMessage: sourceStatusMessage,
    message,
    error: sourceError,
    columns,
    unicodeProfile,
    height: sourceHeight,
    submitLabel = "send",
    cancelLabel: sourceCancelLabel,
    submitCommandId = "composer.submit",
    cancelCommandId = "composer.cancel",
    showCancel = true,
    tools: sourceTools,
    toolStates,
    toolLabel = "tools",
    attachments,
    className: sourceClassName,
    bindings,
    partStyles,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_COMPOSER_LABEL_LENGTH, "composer");
  const safeColumns = boundedColumns(columns ?? DEFAULT_COMPOSER_COLUMNS);
  const safeHeight = boundedHeight(
    sourceHeight ?? compactHeight(value, controller?.snapshot.value),
  );
  const safeStatus =
    sourceError === undefined || sourceError.trim().length === 0 ? status : "error";
  const statusMessage = boundedOptional(
    sourceStatusMessage ?? message,
    MAX_COMPOSER_MESSAGE_LENGTH,
  );
  const error = boundedOptional(sourceError, MAX_COMPOSER_MESSAGE_LENGTH);
  const isLoading = loading || safeStatus === "loading";
  const effectiveStatus = isLoading ? "loading" : safeStatus;
  const editorDisabled = disabled;
  const submitDisabled = disabled || isLoading;
  const safeTools = boundedTools(sourceTools ?? toolStates);
  const surfaces = composerSurfaceStyles(sourceClassName, rest.style, partStyles);
  const editor = composerEditor({
    cancelDisabled: disabled,
    cancelCommandId,
    controller,
    disabled: editorDisabled,
    id: controller === undefined ? suffixedId(props.id, "editor") : undefined,
    label: `${label} input`,
    placeholder: boundedText(placeholder, MAX_COMPOSER_MESSAGE_LENGTH, "write a message"),
    className: composerPartClassName(surfaces.editor),
    restStyle: composerPartStyle(surfaces.editor),
    semantics: rest.semantics,
    submitCommandId,
    submitDisabled,
    value,
    height: safeHeight,
  });
  const controls = controlsSurface({
    cancelCommandId,
    cancelLabel: sourceCancelLabel,
    disabled,
    isLoading,
    label,
    showCancel: showCancel && isLoading,
    submitCommandId,
    submitLabel,
    partStyle: surfaces.actions,
  });
  const statusSurface = renderStatus(effectiveStatus, statusMessage, error, label, surfaces.status);
  const attachmentSurface = renderAttachments(attachments, label, surfaces.attachments);
  const toolSurface =
    safeTools.length === 0
      ? undefined
      : renderTools(
          safeTools,
          toolLabel,
          safeColumns,
          unicodeProfile,
          surfaces.tools,
          surfaces.tool,
        );
  const content: UIChild[] = [];
  if (attachmentSurface !== undefined) content.push(attachmentSurface);
  content.push(editor, controls);
  if (statusSurface !== undefined) content.push(statusSurface);
  if (toolSurface !== undefined) content.push(toolSurface);
  if (children !== undefined) content.push(...flattenChildren(children));

  return NativeView(
    cleanProps({
      ...rest,
      className: surfaces.rootClassName,
      id: props.id,
      children: content,
      label,
      style: composerStyle(surfaces.rootStyle),
      semantics: composerSemantics(
        rest.semantics,
        label,
        disabled,
        isLoading,
        effectiveStatus,
        safeTools.length,
      ),
      bindings,
    }),
  );
};

interface ComposerEditorOptions {
  readonly cancelDisabled: boolean;
  readonly cancelCommandId: string;
  readonly controller: TextInputController | undefined;
  readonly disabled: boolean;
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly placeholder: string;
  readonly className: UICommonProps["className"] | undefined;
  readonly restStyle: UIStyle | undefined;
  readonly semantics: UISemantics | undefined;
  readonly submitCommandId: string;
  readonly submitDisabled: boolean;
  readonly value: string | undefined;
  readonly height: number;
}

function composerEditor(options: ComposerEditorOptions): UIElement {
  const bindings = editorBindings(
    options.submitCommandId,
    options.cancelCommandId,
    options.submitDisabled,
    options.cancelDisabled,
  );
  const surfaceStyle = editorSurfaceStyle(options.restStyle);
  const sourceEditor = Editor({
    id: options.id,
    label: options.label,
    className: options.className,
    value: options.value,
    placeholder: options.placeholder,
    height: options.height,
    controller: options.controller,
    // Editor disables every supplied binding when disabled. Keep the
    // selective submit/cancel contract in the explicit bindings instead.
    disabled: false,
    bindings,
    style: surfaceStyle,
  });
  const editor = options.disabled
    ? createElement(
        "input",
        {
          ...sourceEditor.props,
          style: mergeInteraction(
            mergeLayout(surfaceStyle, {
              width: fraction(1),
              overflow: "clip",
            }),
            { disabled: true, focusable: true },
          ),
          semantics: withRole(
            withValue(
              withDisabled(options.semantics, true),
              options.controller?.snapshot.value ?? options.value,
            ),
            "textbox",
            options.label,
          ),
          bindings,
        },
        sourceEditor.children,
        sourceEditor.key,
      )
    : sourceEditor;
  return options.controller === undefined
    ? editor
    : retainInputControllerMetadata(editor, options.controller, true);
}

function controlsSurface(options: {
  readonly cancelCommandId: string;
  readonly cancelLabel: string | undefined;
  readonly disabled: boolean;
  readonly isLoading: boolean;
  readonly label: string;
  readonly showCancel: boolean;
  readonly submitCommandId: string;
  readonly submitLabel: string;
  readonly partStyle: UIPartStyle | undefined;
}): UIElement {
  const submitLabel = boundedText(options.submitLabel, MAX_COMPOSER_LABEL_LENGTH, "send");
  const cancelLabel = boundedText(
    options.cancelLabel,
    MAX_COMPOSER_LABEL_LENGTH,
    options.isLoading ? "stop" : "cancel",
  );
  const submitDisabled = options.disabled || options.isLoading;
  const submit = Button({
    label: submitLabel,
    commandId: options.submitCommandId,
    disabled: submitDisabled,
    bindings: actionBindings(
      options.submitCommandId,
      `${submitLabel} ${options.label}`,
      submitDisabled,
      ["Enter", " "],
    ),
    style: controlStyle(fraction(2)),
    children: Text({ text: submitLabel }),
  });
  const controls: UIElement[] = [submit];
  if (options.showCancel && options.isLoading) {
    const cancel = Button({
      label: cancelLabel,
      commandId: options.cancelCommandId,
      disabled: options.disabled,
      bindings: actionBindings(
        options.cancelCommandId,
        `${cancelLabel} ${options.label}`,
        options.disabled,
        ["Escape"],
      ),
      style: controlStyle(fraction(1)),
      children: Text({ text: cancelLabel }),
    });
    controls.push(cancel);
  }
  const surface = NativeView({
    children: controls,
    label: `${options.label} actions`,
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
      name: `${options.label} actions`,
      value: options.isLoading ? "loading" : "ready",
    },
  });
  return applyPartStyle(surface, options.partStyle);
}

function renderStatus(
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

function renderAttachments(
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

function renderTools(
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

function editorBindings(
  submitCommandId: string,
  cancelCommandId: string,
  submitDisabled: boolean,
  cancelDisabled: boolean,
): readonly UIActionBinding[] {
  return Object.freeze([
    actionBinding(submitCommandId, "submit composer", submitDisabled, ["Control+Enter"], false),
    actionBinding(cancelCommandId, "cancel composer", cancelDisabled, ["Escape"], false),
  ]);
}

function actionBinding(
  commandId: string,
  title: string,
  disabled: boolean,
  keys: readonly string[],
  pointer: boolean,
): UIActionBinding {
  return createActionBinding({
    commandId,
    title,
    disabled,
    keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze([...keys]) })]),
    pointerRoutes: Object.freeze(pointer ? [{ gesture: "activate", button: "primary" }] : []),
  });
}

interface ComposerSurfaceStyles {
  readonly rootClassName: UICommonProps["className"] | undefined;
  readonly rootStyle: UIStyle | undefined;
  readonly editor: UIPartStyle | undefined;
  readonly actions: UIPartStyle | undefined;
  readonly status: UIPartStyle | undefined;
  readonly tools: UIPartStyle | undefined;
  readonly tool: UIPartStyle | undefined;
  readonly attachments: UIPartStyle | undefined;
}

function composerSurfaceStyles(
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
    status: mergeSurfacePartStyle(inherited, partStyles?.status),
    tools: mergeSurfacePartStyle(inherited, partStyles?.tools),
    tool: mergeSurfacePartStyle(inherited, partStyles?.tool),
    attachments: mergeSurfacePartStyle(inherited, partStyles?.attachments),
  };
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

function composerPartClassName(
  part: UIPartStyle | undefined,
): UICommonProps["className"] | undefined {
  return part?.className;
}

function composerPartStyle(part: UIPartStyle | undefined): UIStyle | undefined {
  return part?.style;
}

function composerStyle(style: UIStyle | undefined): UIStyle {
  return mergeLayout(style, {
    direction: "column",
    width: fraction(1),
    gap: style?.layout?.gap ?? 0,
    overflow: style?.layout?.overflow ?? "clip",
  });
}

function editorSurfaceStyle(style: UIStyle | undefined): UIStyle {
  return mergeLayout(style, {
    width: fraction(1),
    padding: 0,
    overflow: "clip",
  });
}

function controlStyle(width: ReturnType<typeof fraction>): UIStyle {
  return {
    layout: {
      direction: "row",
      width,
      height: cells(1),
      padding: 0,
      overflow: "clip",
    },
    interaction: { focusable: false },
  };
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

function composerSemantics(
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

function boundedTools(tools: readonly ComposerTool[] | undefined): readonly ComposerTool[] {
  if (tools === undefined || tools.length === 0) return [];
  return Object.freeze(
    tools.slice(0, MAX_COMPOSER_TOOLS).map((tool) => Object.freeze({ ...tool })),
  );
}

function boundedHeight(value: number): number {
  if (!Number.isSafeInteger(value)) return DEFAULT_COMPOSER_HEIGHT;
  return Math.max(1, Math.min(128, value));
}

function compactHeight(value: string | undefined, controllerValue: string | undefined): number {
  const source = controllerValue ?? value;
  if (source === undefined || source.length === 0) return DEFAULT_COMPOSER_HEIGHT;
  return Math.max(1, Math.min(2, source.split(/\r?\n/gu).length));
}

function boundedOptional(value: string | undefined, maximum: number): string | undefined {
  if (value === undefined) return undefined;
  const bounded = boundedText(value, maximum, "");
  return bounded.length === 0 ? undefined : bounded;
}

function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = value === undefined ? fallback : value.replace(/[\r\n]+/gu, " ").trim();
  if (source.length === 0) return fallback;
  if (source.length <= maximum) return source;
  return boundedGraphemePrefix(source, maximum);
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

function suffixedId(id: UIKey | undefined, suffix: string): UIKey | undefined {
  return id === undefined ? undefined : boundedComponentId(`${String(id)}:${suffix}`);
}

function flattenChildren(children: UIChild): UIChild[] {
  if (isUIChildArray(children)) return children.flatMap((child) => flattenChildren(child));
  if (children === null || typeof children === "boolean") return [];
  return [children];
}

function isUIChildArray(value: UIChild): value is readonly UIChild[] {
  return Array.isArray(value);
}
