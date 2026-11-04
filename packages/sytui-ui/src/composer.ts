import type { CatalogueComponent } from "./component-types.ts";
import { View as NativeView, type UIElement } from "@sytui/jsx";
import { MAX_COMPOSER_MESSAGE_LENGTH, type ComposerProps } from "./composer-model.ts";
import { composerEditor, suffixedId } from "./composer-editing.ts";
import { controlsSurface } from "./composer-submission.ts";
import {
  composerContent,
  composerPartClassName,
  composerPartStyle,
  composerSemantics,
  composerStyle,
  composerSurfaceStyles,
} from "./composer-rendering.ts";
import { composerState } from "./composer-state.ts";
import { cleanProps } from "./component-utils.ts";
import { boundedText } from "./composer-validation.ts";
import { withResponsiveColumns } from "./responsive.ts";

export {
  DEFAULT_COMPOSER_COLUMNS,
  DEFAULT_COMPOSER_HEIGHT,
  MAX_COMPOSER_LABEL_LENGTH,
  MAX_COMPOSER_MESSAGE_LENGTH,
  MAX_COMPOSER_TOOL_DETAIL_LENGTH,
  MAX_COMPOSER_TOOLS,
} from "./composer-model.ts";
export type {
  ComposerProps,
  ComposerStatus,
  ComposerTool,
  ComposerToolState,
  ComposerToolStatus,
} from "./composer-model.ts";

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
    submitKeyboardRoutes,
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
  const state = composerState({
    label: sourceLabel,
    columns,
    height: sourceHeight,
    error: sourceError,
    status,
    statusMessage: sourceStatusMessage,
    message,
    loading,
    tools: sourceTools,
    toolStates,
    disabled,
    value,
    controller,
  });
  const surfaces = composerSurfaceStyles(sourceClassName, rest.style, partStyles);
  const editor = composerEditor({
    cancelDisabled: disabled,
    cancelCommandId,
    controller,
    disabled,
    id: controller === undefined ? suffixedId(props.id, "editor") : undefined,
    label: `${state.label} input`,
    placeholder: boundedText(placeholder, MAX_COMPOSER_MESSAGE_LENGTH, "write a message"),
    className: composerPartClassName(surfaces.editor),
    restStyle: composerPartStyle(surfaces.editor),
    semantics: rest.semantics,
    submitCommandId,
    submitKeyboardRoutes,
    submitDisabled: state.submitDisabled,
    value,
    height: state.height,
  });
  const controls = controlsSurface({
    cancelCommandId,
    cancelLabel: sourceCancelLabel,
    disabled,
    isLoading: state.isLoading,
    label: state.label,
    showCancel: showCancel && state.isLoading,
    submitCommandId,
    submitLabel,
    submitPartStyle: surfaces.submit,
    partStyle: surfaces.actions,
    cancelPartStyle: surfaces.cancel,
  });
  const content = composerContent({
    children,
    state,
    attachments,
    toolLabel,
    unicodeProfile,
    surfaces,
    editor,
    controls,
  });

  return NativeView(
    cleanProps({
      ...rest,
      className: surfaces.rootClassName,
      id: props.id,
      children: content,
      label: state.label,
      style: composerStyle(surfaces.rootStyle),
      semantics: composerSemantics(
        rest.semantics,
        state.label,
        disabled,
        state.isLoading,
        state.effectiveStatus,
        state.tools.length,
      ),
      bindings,
    }),
  );
};
