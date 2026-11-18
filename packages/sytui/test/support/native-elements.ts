import {
  Input as NativeInput,
  Text,
  View,
  retainInputController,
  type InputProps,
  type UIActionBinding,
  type UIChild,
  type UIElement,
  type UICommonProps,
} from "../../src/jsx/index.ts";

/**
 * Minimal focusable elements for tests of the native facade host. They build
 * plain native `view`/`input` elements, so these tests exercise host behaviour
 * (focus, routing, publication) without a component catalogue.
 */

export interface ButtonProps extends UICommonProps {
  readonly commandId?: string;
  readonly label?: string;
  readonly disabled?: boolean;
  readonly children?: UIChild;
}

export function Button(props: ButtonProps): UIElement {
  const { commandId = "button.activate", label = "button", disabled = false, ...rest } = props;
  const binding: UIActionBinding = {
    commandId,
    title: label,
    disabled,
    keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
    pointerRoutes: [{ gesture: "activate", button: "primary" }],
  };
  const children =
    typeof rest.children === "string" ? Text({ text: rest.children }) : rest.children;
  return View({
    ...rest,
    label,
    className: rest.className ?? "focus:inverse",
    ...(children === undefined ? {} : { children }),
    style: {
      ...rest.style,
      interaction: { ...rest.style?.interaction, disabled, focusable: true },
    },
    semantics: {
      ...rest.semantics,
      role: "button",
      ...(label === undefined ? {} : { label }),
      ...(disabled ? { disabled } : {}),
    },
    bindings: rest.bindings ?? [binding],
  });
}

interface InputSnapshotLike {
  readonly value?: string;
  readonly cursor?: number;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
  readonly viewport?: unknown;
}

export interface FocusInputProps extends InputProps {
  readonly label?: string;
  readonly controller?: { readonly snapshot: InputSnapshotLike };
}

export function Input(props: FocusInputProps): UIElement {
  const { controller, label = "input", ...rest } = props;
  const snapshot = controller?.snapshot;
  const multiline = rest.multiline === true;
  const element = NativeInput({
    ...rest,
    ...(snapshot?.cursor === undefined ? {} : { cursor: snapshot.cursor }),
    ...(snapshot?.selectionStart === undefined ? {} : { selectionStart: snapshot.selectionStart }),
    ...(snapshot?.selectionEnd === undefined ? {} : { selectionEnd: snapshot.selectionEnd }),
    ...(snapshot?.viewport === undefined ? {} : { viewport: snapshot.viewport }),
    value: snapshot?.value ?? rest.value ?? "",
    multiline,
    style: { ...rest.style, interaction: { ...rest.style?.interaction, focusable: true } },
    semantics: { ...rest.semantics, role: "textbox", label },
    bindings: rest.bindings ?? [
      {
        commandId: "input.focus",
        title: "focus input",
        keyboardRoutes: [{ keys: [multiline ? "Control+Enter" : "Enter"] }],
        pointerRoutes: [
          { gesture: "activate", button: "primary" },
          { gesture: "drag", button: "primary" },
        ],
      },
    ],
  } as InputProps);
  return controller === undefined ? element : retainInputController(element, controller, multiline);
}

export { Text, View };
