import {
  createElement,
  retainInputControllerMetadata,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import type { TextInputController } from "@sytui/controllers";
import { createActionBinding } from "./actions.ts";
import {
  fraction,
  mergeInteraction,
  mergeLayout,
  withDisabled,
  withRole,
  withValue,
} from "./component-helpers.ts";
import { boundedComponentId } from "./component-utils.ts";
import { Editor } from "./overlays.ts";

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

export function composerEditor(options: ComposerEditorOptions): UIElement {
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
export function suffixedId(id: UIKey | undefined, suffix: string): UIKey | undefined {
  return id === undefined ? undefined : boundedComponentId(`${String(id)}:${suffix}`);
}

function editorSurfaceStyle(style: UIStyle | undefined): UIStyle {
  return mergeLayout(style, {
    width: fraction(1),
    padding: 0,
    overflow: "clip",
  });
}
