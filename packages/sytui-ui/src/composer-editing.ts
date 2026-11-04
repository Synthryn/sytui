import {
  createElement,
  retainInputControllerMetadata,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UIKeyboardRoute,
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
  readonly submitKeyboardRoutes: readonly UIKeyboardRoute[] | undefined;
  readonly submitDisabled: boolean;
  readonly value: string | undefined;
  readonly height: number;
}

export function composerEditor(options: ComposerEditorOptions): UIElement {
  const bindings = editorBindings(
    options.submitCommandId,
    options.submitKeyboardRoutes,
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
const DEFAULT_SUBMIT_ROUTES: readonly UIKeyboardRoute[] = [{ keys: ["Control+Enter"] }];

function editorBindings(
  submitCommandId: string,
  submitKeyboardRoutes: readonly UIKeyboardRoute[] | undefined,
  cancelCommandId: string,
  submitDisabled: boolean,
  cancelDisabled: boolean,
): readonly UIActionBinding[] {
  return Object.freeze([
    actionBinding(
      submitCommandId,
      "submit composer",
      submitDisabled,
      submitKeyboardRoutes ?? DEFAULT_SUBMIT_ROUTES,
    ),
    actionBinding(cancelCommandId, "cancel composer", cancelDisabled, [{ keys: ["Escape"] }]),
  ]);
}

function actionBinding(
  commandId: string,
  title: string,
  disabled: boolean,
  keyboardRoutes: readonly UIKeyboardRoute[],
): UIActionBinding {
  return createActionBinding({
    commandId,
    title,
    disabled,
    keyboardRoutes,
    pointerRoutes: Object.freeze([]),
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
